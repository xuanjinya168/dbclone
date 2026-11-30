/**
 * ClickHouse 连接与写入。CH→CH 克隆靠 SHOW CREATE TABLE 保留引擎、排序键、注释，
 * 数据用 JSONEachRow 往返，日期/DateTime 保持字符串，避免被 JS Date 改掉。
 *
 * UX-04：缓存键纳入密码摘要，并在连库失败时主动失效，避免改密后继续复用错误凭据。
 */
import crypto from "node:crypto";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { quoteIdent } from "./guard";

export type ChConn = {
  host: string;
  port: number;
  username: string;
  password: string;
};

const SYSTEM_DBS = new Set(["system", "information_schema", "INFORMATION_SCHEMA"]);
const clients = new Map<string, ClickHouseClient>();

function passwordDigest(password: string): string {
  return crypto.createHash("sha256").update(password || "").digest("hex").slice(0, 16);
}

function keyOf(c: ChConn) {
  return [c.host, c.port, c.username, passwordDigest(c.password)].join(":");
}

export function getChClient(c: ChConn) {
  const key = keyOf(c);
  if (!clients.has(key)) {
    clients.set(
      key,
      createClient({
        url: "http://" + c.host + ":" + c.port,
        username: c.username,
        password: c.password,
        request_timeout: 300000,
        clickhouse_settings: {
          date_time_input_format: "best_effort",
          output_format_json_quote_64bit_integers: 1,
          output_format_json_quote_decimals: 1,
        },
      })
    );
  }
  return clients.get(key)!;
}

export function invalidateChClient(c: ChConn) {
  const key = keyOf(c);
  const existing = clients.get(key);
  if (existing) {
    clients.delete(key);
    existing.close().catch(() => {});
  }
}

export async function chCommand(c: ChConn, query: string) {
  await getChClient(c).command({ query });
}

export async function chQuery<T>(c: ChConn, query: string): Promise<T[]> {
  const result = await getChClient(c).query({ query, format: "JSONEachRow" });
  return result.json<T>();
}

export async function chInsert(c: ChConn, db: string, table: string, values: Record<string, unknown>[]) {
  if (!values.length) return;
  await getChClient(c).insert({
    table: `${quoteIdent(db)}.${quoteIdent(table)}`,
    values,
    format: "JSONEachRow",
    clickhouse_settings: {
      date_time_input_format: "best_effort",
    },
  });
}

export async function chListDatabases(c: ChConn) {
  const rows = await chQuery<{ name: string }>(c, "SELECT name FROM system.databases");
  return rows.map((row) => row.name).filter((name) => name && !SYSTEM_DBS.has(name));
}

export async function chListTables(c: ChConn, database: string) {
  const rows = await chQuery<{ name: string; total_rows: string | number; engine: string; comment: string }>(
    c,
    "SELECT name, total_rows, engine, comment FROM system.tables WHERE database = '" +
      database.replace(/'/g, "\\'") +
      "' AND is_temporary = 0 AND engine NOT LIKE '%View%' AND engine NOT IN ('Dictionary','Kafka','RabbitMQ','NATS')"
  );
  return rows.map((row) => ({
    tableName: row.name,
    rowCount: Number(row.total_rows || 0),
    engine: row.engine || "",
    comment: row.comment || "",
  }));
}

/** 改成目标库表名，去掉 UUID / ON CLUSTER，避免换库后冲突 */
export function rewriteCreateTable(sql: string, db: string, table: string) {
  let out = sql.trim().replace(/;+\s*$/, "");
  out = out.replace(/\s+UUID\s+'[^']+'/i, "");
  out = out.replace(/\s+ON CLUSTER\s+('[^']+'|`[^`]+`|[A-Za-z0-9_]+)/i, "");
  out = out.replace(
    /^CREATE TABLE\s+(IF NOT EXISTS\s+)?((`[^`]+`|[A-Za-z0-9_]+)\s*\.\s*)?(`[^`]+`|[A-Za-z0-9_]+)/i,
    `CREATE TABLE IF NOT EXISTS ${quoteIdent(db)}.${quoteIdent(table)}`
  );
  return out;
}
