/**
 * MySQL 引擎适配器：连接池管理、元数据探测、库表创建与分批覆盖写入全部内聚在此。
 * - 缓存键纳入密码 SHA-256 摘要，改密不会命中错池（UX-04）；
 * - 启用 dateStrings: true 避免日期时区偏移；
 * - 使用 serializeMysqlCell 正确序列化 JSON 对象/数组列；
 * - 写入前关外键检查，finally 中恢复 SET FOREIGN_KEY_CHECKS = 1。
 */
import crypto from "node:crypto";
import mysql from "mysql2/promise";
import type { DbConfig, SyncResultSnapshot, TableInfo } from "../../../shared/types/db.ts";
import { normalizeDbConfig } from "../../../shared/utils/endpoint.ts";
import { quoteIdent, serializeMysqlCell } from "../guard.ts";
import type { CopyTableParams, DbAdapter } from "./types.ts";

const SYSTEM_DBS = new Set(["information_schema", "mysql", "performance_schema", "sys"]);
const pools = new Map<string, mysql.Pool>();

function passwordDigest(password: string): string {
  return crypto.createHash("sha256").update(password || "").digest("hex").slice(0, 16);
}

function poolKey(config: DbConfig): string {
  return [config.engine, config.host, config.port, config.username, passwordDigest(config.password), config.database || ""].join(":");
}

function getPool(rawConfig: Partial<DbConfig>): mysql.Pool {
  const c = normalizeDbConfig(rawConfig);
  const key = poolKey(c);
  if (!pools.has(key)) {
    pools.set(
      key,
      mysql.createPool({
        host: c.host,
        port: c.port,
        user: c.username,
        password: c.password,
        database: c.database,
        waitForConnections: true,
        connectionLimit: 20,
        connectTimeout: 10000,
        charset: "utf8mb4",
        dateStrings: true,
        multipleStatements: false,
      })
    );
  }
  return pools.get(key)!;
}

function invalidatePool(rawConfig: Partial<DbConfig>) {
  const key = poolKey(normalizeDbConfig(rawConfig));
  const existing = pools.get(key);
  if (existing) {
    pools.delete(key);
    existing.end().catch(() => {});
  }
}

async function withConn<T>(config: Partial<DbConfig>, fn: (conn: mysql.PoolConnection) => Promise<T>): Promise<T> {
  const conn = await getPool(config).getConnection();
  try {
    return await fn(conn);
  } finally {
    conn.release();
  }
}

async function getCreateSql(conn: mysql.PoolConnection, tableName: string): Promise<string> {
  const [rows] = await conn.query(`SHOW CREATE TABLE ${quoteIdent(tableName)}`);
  const first = (rows as Record<string, string>[])[0];
  const sql = first && (first["Create Table"] || Object.values(first)[1]);
  if (!sql) {
    throw new Error(`无法获取表 ${tableName} 的创建语句`);
  }
  return sql;
}

async function getWritableColumns(conn: mysql.PoolConnection, dbName: string, tableName: string): Promise<string[]> {
  const [rows] = await conn.query(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND (GENERATION_EXPRESSION IS NULL OR GENERATION_EXPRESSION = '') ORDER BY ORDINAL_POSITION",
    [dbName, tableName]
  );
  return (rows as { COLUMN_NAME: string }[]).map((row) => row.COLUMN_NAME);
}

export const mysqlAdapter: DbAdapter = {
  engine: "mysql",

  async testConnection(config: DbConfig) {
    await withConn(config, async (conn) => {
      await conn.query("SELECT 1");
    });
  },

  invalidate(config: DbConfig) {
    invalidatePool(config);
  },

  async listDatabases(config: DbConfig): Promise<string[]> {
    const rows = await withConn(config, async (conn) => {
      const [result] = await conn.query("SHOW DATABASES");
      return result as Record<string, string>[];
    });
    return rows
      .map((row) => row.Database || Object.values(row)[0])
      .filter((name): name is string => Boolean(name && !SYSTEM_DBS.has(name)));
  },

  async listTables(config: DbConfig, databaseName: string): Promise<TableInfo[]> {
    const rows = await withConn({ ...config, database: databaseName }, async (conn) => {
      const [result] = await conn.query(
        "SELECT TABLE_NAME, TABLE_ROWS, ENGINE, TABLE_COMMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME",
        [databaseName]
      );
      return result as { TABLE_NAME: string; TABLE_ROWS: number; ENGINE: string; TABLE_COMMENT: string }[];
    });
    return rows.map((row) => ({
      tableName: row.TABLE_NAME,
      rowCount: Number(row.TABLE_ROWS || 0),
      engine: row.ENGINE || "",
      comment: row.TABLE_COMMENT || "",
    }));
  },

  async ensureDatabase(config: DbConfig, databaseName: string) {
    await withConn(config, async (conn) => {
      await conn.query(
        `CREATE DATABASE IF NOT EXISTS ${quoteIdent(databaseName)} CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci`
      );
    });
  },

  async copyTable({ source, target, databaseName, tableName, syncMode, batchSize, hooks }: CopyTableParams): Promise<SyncResultSnapshot> {
    const started = Date.now();
    const srcConn = await getPool({ ...source, database: databaseName }).getConnection();
    const tgtConn = await getPool({ ...target, database: databaseName }).getConnection();
    const qTable = quoteIdent(tableName);
    try {
      await tgtConn.query("SET FOREIGN_KEY_CHECKS = 0");
      const createSql = await getCreateSql(srcConn, tableName);
      await tgtConn.query(`DROP TABLE IF EXISTS ${qTable}`);
      await tgtConn.query(createSql);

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

      const columns = await getWritableColumns(srcConn, databaseName, tableName);
      if (!columns.length) {
        return {
          databaseName,
          tableName,
          success: true,
          outcome: "success",
          message: "克隆成功",
          rowsCopied: 0,
          timeMs: Date.now() - started,
        };
      }

      const colList = columns.map(quoteIdent).join(", ");
      const placeholders = columns.map(() => "?").join(", ");
      const [rows] = await srcConn.query(`SELECT ${colList} FROM ${qTable}`);
      let batch: unknown[][] = [];
      let total = 0;

      for (const row of rows as Record<string, unknown>[]) {
        batch.push(columns.map((c) => serializeMysqlCell(row[c])));
        if (batch.length >= batchSize) {
          const valuesSql =
            `INSERT INTO ${qTable} (${colList}) VALUES ` +
            batch.map(() => `(${placeholders})`).join(", ");
          await tgtConn.query(valuesSql, batch.flat());
          total += batch.length;
          batch = [];
          hooks.onProgress(total);
          await hooks.checkControl(total);
        }
      }

      if (batch.length) {
        const valuesSql =
          `INSERT INTO ${qTable} (${colList}) VALUES ` +
          batch.map(() => `(${placeholders})`).join(", ");
        await tgtConn.query(valuesSql, batch.flat());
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
    } finally {
      await tgtConn.query("SET FOREIGN_KEY_CHECKS = 1").catch(() => {});
      srcConn.release();
      tgtConn.release();
    }
  },
};
