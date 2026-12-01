/**
 * ClickHouse 引擎适配器：客户端缓存、DDL 重写、元数据查询与 JSONEachRow 覆盖克隆全部内聚在此。
 * - 缓存键纳入密码 SHA-256 摘要，改密不会复用错凭据（UX-04）；
 * - 保留引擎、排序键、日期类型与字段/表注释，去掉 UUID 与 ON CLUSTER 避免冲突。
 */
import crypto from "node:crypto";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import type { DbConfig, SyncResultSnapshot, TableInfo } from "../../../shared/types/db.ts";
import { quoteIdent } from "../guard.ts";
import type { CopyTableParams, DbAdapter } from "./types.ts";

const SYSTEM_DBS = new Set(["system", "information_schema", "INFORMATION_SCHEMA"]);
const clients = new Map<string, ClickHouseClient>();

function passwordDigest(password: string): string {
  return crypto.createHash("sha256").update(password || "").digest("hex").slice(0, 16);
}

function keyOf(c: DbConfig): string {
  return [c.host, c.port, c.username, passwordDigest(c.password)].join(":");
}

function getChClient(c: DbConfig): ClickHouseClient {
  const key = keyOf(c);
  if (!clients.has(key)) {
    clients.set(
      key,
      createClient({
        url: `http://${c.host}:${c.port}`,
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

function invalidateChClient(c: DbConfig) {
  const key = keyOf(c);
  const existing = clients.get(key);
  if (existing) {
    clients.delete(key);
    existing.close().catch(() => {});
  }
}

async function chCommand(c: DbConfig, query: string) {
  await getChClient(c).command({ query });
}

async function chQuery<T>(c: DbConfig, query: string): Promise<T[]> {
  const result = await getChClient(c).query({ query, format: "JSONEachRow" });
  return result.json<T>();
}

async function chInsert(c: DbConfig, db: string, table: string, values: Record<string, unknown>[]) {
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

/** 改成目标库表名，去掉 UUID / ON CLUSTER，避免换库后冲突 */
export function rewriteCreateTable(sql: string, db: string, table: string): string {
  let out = sql.trim().replace(/;+\s*$/, "");
  out = out.replace(/\s+UUID\s+'[^']+'/i, "");
  out = out.replace(/\s+ON CLUSTER\s+('[^']+'|`[^`]+`|[A-Za-z0-9_]+)/i, "");
  out = out.replace(
    /^CREATE TABLE\s+(IF NOT EXISTS\s+)?((`[^`]+`|[A-Za-z0-9_]+)\s*\.\s*)?(`[^`]+`|[A-Za-z0-9_]+)/i,
    `CREATE TABLE IF NOT EXISTS ${quoteIdent(db)}.${quoteIdent(table)}`
  );
  return out;
}

export const clickhouseAdapter: DbAdapter = {
  engine: "clickhouse",

  async testConnection(config: DbConfig) {
    await chQuery(config, "SELECT 1");
  },

  invalidate(config: DbConfig) {
    invalidateChClient(config);
  },

  async listDatabases(config: DbConfig): Promise<string[]> {
    const rows = await chQuery<{ name: string }>(config, "SELECT name FROM system.databases");
    return rows.map((row) => row.name).filter((name) => Boolean(name && !SYSTEM_DBS.has(name)));
  },

  async listTables(config: DbConfig, databaseName: string): Promise<TableInfo[]> {
    const rows = await chQuery<{ name: string; total_rows: string | number; engine: string; comment: string }>(
      config,
      `SELECT name, total_rows, engine, comment FROM system.tables WHERE database = '${databaseName.replace(/'/g, "\\'")}' AND is_temporary = 0 AND engine NOT LIKE '%View%' AND engine NOT IN ('Dictionary','Kafka','RabbitMQ','NATS')`
    );
    return rows.map((row) => ({
      tableName: row.name,
      rowCount: Number(row.total_rows || 0),
      engine: row.engine || "",
      comment: row.comment || "",
    }));
  },

  async ensureDatabase(config: DbConfig, databaseName: string) {
    await chCommand(config, `CREATE DATABASE IF NOT EXISTS ${quoteIdent(databaseName)}`);
  },

  async copyTable({ source, target, databaseName, tableName, syncMode, batchSize, hooks }: CopyTableParams): Promise<SyncResultSnapshot> {
    const started = Date.now();
    const qFull = `${quoteIdent(databaseName)}.${quoteIdent(tableName)}`;
    const created = await chQuery<{ statement: string }>(source, `SHOW CREATE TABLE ${qFull}`);
    const statement = created[0]?.statement;
    if (!statement) {
      throw new Error(`无法获取表 ${tableName} 的创建语句`);
    }

    await chCommand(target, `DROP TABLE IF EXISTS ${qFull}`);
    await chCommand(target, rewriteCreateTable(statement, databaseName, tableName));

    if (syncMode === "structure") {
      return {
        databaseName,
        tableName,
        success: true,
        outcome: "success",
        message: "表结构已重建（空表）",
        rowsCopied: 0,
        timeMs: Date.now() - started,
      };
    }

    const rows = await chQuery<Record<string, unknown>>(source, `SELECT * FROM ${qFull}`);
    let batch: Record<string, unknown>[] = [];
    let total = 0;

    for (const row of rows) {
      batch.push(row);
      if (batch.length >= batchSize) {
        await chInsert(target, databaseName, tableName, batch);
        total += batch.length;
        batch = [];
        hooks.onProgress(total);
        await hooks.checkControl(total);
      }
    }

    if (batch.length) {
      await chInsert(target, databaseName, tableName, batch);
      total += batch.length;
    }

    return {
      databaseName,
      tableName,
      success: true,
      outcome: "success",
      message: "克隆成功",
      rowsCopied: total,
      timeMs: Date.now() - started,
    };
  },
};
