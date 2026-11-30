/**
 * 服务端业务核心。API 文件只做路由，真正连库、预检、克隆、存账号都在这里。
 *
 * 覆盖克隆模型：
 * 1. preflightCheck 校验异构/同实例防呆，并探测目标端已有库表，返回覆盖影响面
 * 2. startSync 创建 job，丢进内存 Map，立刻返回 jobId（不阻塞 HTTP）
 * 3. setImmediate 里用 N 个 worker 并行重建并拷贝表
 * 4. 前端拿 jobId 轮询 getJob 看进度；页面刷新后可通过 getActiveJob 自动续接
 * 5. 同一时刻只允许一个 running/paused 任务（activeJobId）
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import {
  chCommand,
  chInsert,
  chListDatabases,
  chListTables,
  chQuery,
  invalidateChClient,
  rewriteCreateTable,
} from "./clickhouse";
import {
  computeJobTerminalStatus,
  defaultPortOf,
  formatConnError,
  isSameEndpoint,
  normalizeEngine,
  quoteIdent,
  serializeMysqlCell,
  summarizeJobProgress,
  type AccountEnv,
  type Engine,
  type TableOutcome,
} from "./guard";

const SYSTEM_DBS = new Set(["information_schema", "mysql", "performance_schema", "sys"]);
const MAX_JOB_HISTORY = 20;
// 连接池按 engine:host:port:user:pwdHash:database 复用，改密不会复用错凭据（UX-04）
const pools = new Map<string, mysql.Pool>();
const jobs = new Map<string, SyncJobState>();
let activeJobId: string | null = null;
let lastJobId: string | null = null;

const ACCOUNT_FILE = path.resolve(fileURLToPath(new URL("../../data/db-accounts.json", import.meta.url)));

type DbConfig = {
  engine: Engine;
  host: string;
  port: number;
  username: string;
  password: string;
  database?: string;
};

type RunningTable = {
  databaseName: string;
  tableName: string;
  rowsCopied: number;
  estimatedRows: number;
  startedAt: number;
};

type PendingTable = {
  databaseName: string;
  tableName: string;
  estimatedRows: number;
};

type SyncResult = {
  databaseName: string;
  tableName: string;
  success: boolean;
  outcome: TableOutcome;
  rowsCopied: number;
  timeMs: number;
  message: string;
};

type SyncMode = "full" | "structure";

type SyncJobState = {
  id: string;
  engine: Engine;
  sourceLabel: string;
  targetLabel: string;
  status: "running" | "paused" | "success" | "partial_failed" | "failed" | "stopped";
  message: string;
  pauseRequested: boolean;
  stopRequested: boolean;
  totalTables: number;
  parallelism: number;
  batchSize: number;
  syncMode: SyncMode;
  startedAt: number;
  finishedAt: number | null;
  running: Map<string, RunningTable>;
  pending: PendingTable[];
  results: SyncResult[];
};

function normalizeConfig(config: Partial<DbConfig> = {}): DbConfig {
  const engine = normalizeEngine(config.engine);
  return {
    engine,
    host: String(config.host || "").trim(),
    port: Number(config.port || defaultPortOf(engine)),
    username: String(config.username || "").trim(),
    password: config.password == null ? "" : String(config.password),
    database: config.database ? String(config.database) : undefined,
  };
}

function passwordDigest(password: string): string {
  return crypto.createHash("sha256").update(password || "").digest("hex").slice(0, 16);
}

function poolKey(config: Partial<DbConfig>) {
  const c = normalizeConfig(config);
  return [c.engine, c.host, c.port, c.username, passwordDigest(c.password), c.database || ""].join(":");
}

function getPool(config: Partial<DbConfig>) {
  const c = normalizeConfig(config);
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

function invalidatePool(config: Partial<DbConfig>) {
  const key = poolKey(config);
  const existing = pools.get(key);
  if (existing) {
    pools.delete(key);
    existing.end().catch(() => {});
  }
}

async function withConn<T>(config: Partial<DbConfig>, fn: (conn: mysql.PoolConnection) => Promise<T>) {
  const pool = getPool(config);
  const conn = await pool.getConnection();
  try {
    return await fn(conn);
  } finally {
    conn.release();
  }
}

function ok(data?: unknown, extra?: Record<string, unknown>) {
  return Object.assign({ success: true, data }, extra || {});
}

function fail(message: string) {
  return { success: false, message };
}

function endpointLabel(config: Partial<DbConfig>): string {
  const c = normalizeConfig(config);
  return `${c.host || "(未填主机)"}:${c.port}`;
}

async function testConnection(config: Partial<DbConfig>) {
  const c = normalizeConfig(config);
  if (!c.host) {
    return fail("请填写主机地址");
  }
  if (!c.username) {
    return fail("请填写用户名");
  }
  try {
    if (c.engine === "clickhouse") {
      await chQuery(c, "SELECT 1");
      return { success: true, message: "连接成功" };
    }
    await withConn(c, async (conn) => {
      await conn.query("SELECT 1");
    });
    return { success: true, message: "连接成功" };
  } catch (e) {
    // 失败时丢弃缓存池/客户端，避免下次重试残留旧状态（UX-04）
    if (c.engine === "clickhouse") invalidateChClient(c);
    else invalidatePool(c);
    return fail(formatConnError(e, c.host, c.port));
  }
}

async function listDatabasesRaw(config: Partial<DbConfig>): Promise<string[]> {
  const c = normalizeConfig(config);
  if (c.engine === "clickhouse") {
    return chListDatabases(c);
  }
  const rows = await withConn(c, async (conn) => {
    const [result] = await conn.query("SHOW DATABASES");
    return result as Record<string, string>[];
  });
  return rows
    .map((row) => row.Database || Object.values(row)[0])
    .filter((name): name is string => Boolean(name && !SYSTEM_DBS.has(name)));
}

async function listDatabases(config: Partial<DbConfig>) {
  return ok(await listDatabasesRaw(config));
}

async function listTablesRaw(config: Partial<DbConfig>) {
  const c = normalizeConfig(config);
  if (c.engine === "clickhouse") {
    return chListTables(c, c.database || "");
  }
  const rows = await withConn(c, async (conn) => {
    const [result] = await conn.query(
      "SELECT TABLE_NAME, TABLE_ROWS, ENGINE, TABLE_COMMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME",
      [c.database]
    );
    return result as { TABLE_NAME: string; TABLE_ROWS: number; ENGINE: string; TABLE_COMMENT: string }[];
  });
  return rows.map((row) => ({
    tableName: row.TABLE_NAME,
    rowCount: Number(row.TABLE_ROWS || 0),
    engine: row.ENGINE || "",
    comment: row.TABLE_COMMENT || "",
  }));
}

async function listTables(config: Partial<DbConfig>) {
  return ok(await listTablesRaw(config));
}

async function listTablesMulti(sourceConfig: Partial<DbConfig>, databases: string[]) {
  const data: Record<string, unknown> = {};
  for (const dbName of databases || []) {
    data[dbName] = await listTablesRaw(Object.assign({}, sourceConfig, { database: dbName }));
  }
  return ok(data);
}

/**
 * UX-01 & UX-08：执行前影响面预检。
 * 检查同构、非同实例、目标连通性，并统计目标端哪些库将被新建、哪些已有表将被 DROP 覆写。
 */
async function preflightCheck(payload: {
  sourceConfig?: Partial<DbConfig>;
  targetConfig?: Partial<DbConfig>;
  dbTableMap?: Record<string, string[]>;
}) {
  const src = normalizeConfig(payload.sourceConfig);
  const tgt = normalizeConfig(payload.targetConfig);
  const dbTableMap = payload.dbTableMap || {};
  const entries = Object.entries(dbTableMap).filter(([, tables]) => Array.isArray(tables) && tables.length > 0);
  if (!entries.length) {
    throw new Error("请至少选择一张表");
  }
  if (src.engine !== tgt.engine) {
    throw new Error("源库和目标库类型必须相同。当前仅支持 MySQL→MySQL 或 ClickHouse→ClickHouse");
  }
  if (!tgt.host || !tgt.username) {
    throw new Error("请先填写目标库的主机地址与用户名");
  }
  if (isSameEndpoint(src, tgt)) {
    throw new Error("源库与目标库指向同一数据库实例，已禁止覆盖克隆以防清空源数据");
  }

  let targetDbs: Set<string>;
  try {
    targetDbs = new Set(await listDatabasesRaw(tgt));
  } catch (e) {
    if (tgt.engine === "clickhouse") invalidateChClient(tgt);
    else invalidatePool(tgt);
    throw new Error("目标库连接预检失败：" + formatConnError(e, tgt.host, tgt.port));
  }

  const newDbs: string[] = [];
  const existingDbs: string[] = [];
  let overwriteCount = 0;
  let createCount = 0;
  const perDb: {
    databaseName: string;
    existsOnTarget: boolean;
    overwriteTables: string[];
    createTables: string[];
  }[] = [];

  for (const [dbName, tables] of entries) {
    const existsOnTarget = targetDbs.has(dbName);
    if (!existsOnTarget) {
      newDbs.push(dbName);
      createCount += tables.length;
      perDb.push({
        databaseName: dbName,
        existsOnTarget: false,
        overwriteTables: [],
        createTables: tables.slice(),
      });
      continue;
    }
    existingDbs.push(dbName);
    const existingList = await listTablesRaw(Object.assign({}, tgt, { database: dbName }));
    const existingNames = new Set(existingList.map((item) => item.tableName));
    const overwriteTables: string[] = [];
    const createTables: string[] = [];
    for (const tableName of tables) {
      if (existingNames.has(tableName)) overwriteTables.push(tableName);
      else createTables.push(tableName);
    }
    overwriteCount += overwriteTables.length;
    createCount += createTables.length;
    perDb.push({
      databaseName: dbName,
      existsOnTarget: true,
      overwriteTables,
      createTables,
    });
  }

  return ok({
    engine: src.engine,
    sourceLabel: endpointLabel(src),
    targetLabel: endpointLabel(tgt),
    summary: {
      totalDbs: entries.length,
      newDbs,
      existingDbs,
      totalTables: overwriteCount + createCount,
      overwriteCount,
      createCount,
    },
    perDb,
  });
}

function normalizeEnv(env: unknown): AccountEnv | undefined {
  if (env === "local" || env === "test" || env === "staging" || env === "prod") return env;
  return undefined;
}

function readAccounts() {
  if (!fs.existsSync(ACCOUNT_FILE)) {
    return [];
  }
  const raw = fs.readFileSync(ACCOUNT_FILE, "utf8").trim();
  if (!raw) {
    return [];
  }
  return JSON.parse(raw);
}

function writeAccounts(accounts: unknown[]) {
  fs.mkdirSync(path.dirname(ACCOUNT_FILE), { recursive: true });
  fs.writeFileSync(ACCOUNT_FILE, JSON.stringify(accounts, null, 2), "utf8");
}

function listAccounts() {
  return ok(readAccounts());
}

function saveAccount(account: Record<string, unknown>) {
  if (!account || !String(account.name || "").trim()) {
    throw new Error("请填写账号名称");
  }
  if (!String(account.host || "").trim()) {
    throw new Error("请填写主机地址");
  }
  if (!String(account.username || "").trim()) {
    throw new Error("请填写用户名");
  }
  const accounts = readAccounts();
  const engine = normalizeEngine(typeof account.engine === "string" ? account.engine : undefined);
  const env = normalizeEnv(account.env);
  const item = {
    id: account.id ? String(account.id) : crypto.randomUUID(),
    name: String(account.name).trim(),
    engine,
    host: String(account.host).trim(),
    port: Number(account.port || defaultPortOf(engine)),
    username: String(account.username).trim(),
    password: account.password == null ? "" : String(account.password),
    ...(env ? { env } : {}),
  };
  const index = accounts.findIndex((a: { id: string }) => a.id === item.id);
  if (index >= 0) {
    accounts[index] = item;
  } else {
    accounts.push(item);
  }
  writeAccounts(accounts);
  return ok(item);
}

function deleteAccount(id: string) {
  const accounts = readAccounts();
  const next = accounts.filter((a: { id: string }) => a.id !== id);
  if (next.length === accounts.length) {
    return fail("账号不存在");
  }
  writeAccounts(next);
  return { success: true, message: "已删除" };
}

/** 给前端的只读快照。把成功/失败/取消/运行中/排队中分开汇报，避免前端误读进度。 */
function snapshot(job: SyncJobState) {
  const runningTables = Array.from(job.running.values()).map((item) => Object.assign({}, item));
  const summary = summarizeJobProgress(job.totalTables, job.results, runningTables);
  const elapsedMs = (job.finishedAt ?? Date.now()) - job.startedAt;
  return {
    id: job.id,
    engine: job.engine,
    sourceLabel: job.sourceLabel,
    targetLabel: job.targetLabel,
    status: job.status,
    message: job.message,
    totalTables: job.totalTables,
    finishedTables: summary.completedTables,
    succeededTables: summary.succeededTables,
    failedTables: summary.failedTables,
    canceledTables: summary.canceledTables,
    totalRowsCopied: summary.totalRowsCopied,
    percent: summary.percent,
    elapsedMs: Math.max(0, elapsedMs),
    parallelism: job.parallelism,
    batchSize: job.batchSize,
    syncMode: job.syncMode,
    stopRequested: job.stopRequested,
    runningTables,
    pendingTables: job.pending.slice(),
    results: job.results.slice(),
  };
}

function refreshMessage(job: SyncJobState) {
  if (job.stopRequested && job.status !== "stopped") {
    job.message = job.running.size ? "正在等待本批提交后停止：" + names(job) : "正在停止...";
    return;
  }
  if (job.pauseRequested || job.status === "paused") {
    job.message = job.running.size
      ? "已暂停，当前表批次提交后停下：" + names(job)
      : "已暂停，点击继续后克隆剩余表";
    return;
  }
  const summary = summarizeJobProgress(job.totalTables, job.results, Array.from(job.running.values()));
  if (!job.running.size) {
    job.message = `已处理 ${summary.completedTables} / ${job.totalTables} 张表`;
    return;
  }
  job.message = `并行克隆中 ${job.running.size} 张：${names(job)}`;
}

function names(job: SyncJobState) {
  return Array.from(job.running.values())
    .map(
      (item) =>
        item.databaseName +
        "." +
        item.tableName +
        (item.rowsCopied ? "（" + item.rowsCopied.toLocaleString("en-US") + "行）" : "")
    )
    .join("，");
}

function keyOf(db: string, table: string) {
  return db + "." + table;
}

async function awaitIfPaused(job: SyncJobState) {
  while (job.pauseRequested && !job.stopRequested) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

function createJob(
  engine: Engine,
  sourceLabel: string,
  targetLabel: string,
  parallelism: number,
  batchSize: number,
  syncMode: SyncMode
): SyncJobState {
  return {
    id: crypto.randomUUID(),
    engine,
    sourceLabel,
    targetLabel,
    status: "running",
    message: syncMode === "structure" ? "准备重建表结构" : "准备覆盖克隆",
    pauseRequested: false,
    stopRequested: false,
    totalTables: 0,
    parallelism,
    batchSize,
    syncMode,
    startedAt: Date.now(),
    finishedAt: null,
    running: new Map(),
    pending: [],
    results: [],
  };
}

function normalizeParallelism(n: number) {
  const value = Number(n || 1);
  if (value < 1) return 1;
  return Math.min(value, 8);
}

function normalizeBatchSize(n: number) {
  const value = Number(n || 1000);
  if (value <= 0) return 1000;
  if (value < 100) return 100;
  return Math.min(value, 10000);
}

async function ensureDatabase(config: Partial<DbConfig>, dbName: string) {
  const c = normalizeConfig(config);
  const qDb = quoteIdent(dbName);
  if (c.engine === "clickhouse") {
    await chCommand(c, `CREATE DATABASE IF NOT EXISTS ${qDb}`);
    return;
  }
  await withConn(c, async (conn) => {
    await conn.query(
      `CREATE DATABASE IF NOT EXISTS ${qDb} CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci`
    );
  });
}

async function getCreateSql(conn: mysql.PoolConnection, tableName: string) {
  const [rows] = await conn.query(`SHOW CREATE TABLE ${quoteIdent(tableName)}`);
  const first = (rows as Record<string, string>[])[0];
  const sql = first && (first["Create Table"] || Object.values(first)[1]);
  if (!sql) {
    throw new Error("无法获取表 " + tableName + " 的创建语句");
  }
  return sql;
}

async function getColumns(conn: mysql.PoolConnection, dbName: string, tableName: string) {
  const [rows] = await conn.query(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND (GENERATION_EXPRESSION IS NULL OR GENERATION_EXPRESSION = '') ORDER BY ORDINAL_POSITION",
    [dbName, tableName]
  );
  return (rows as { COLUMN_NAME: string }[]).map((row) => row.COLUMN_NAME);
}

function stopError(rowsCopied = 0) {
  const error = new Error("STOP") as Error & { code: string; rowsCopied: number };
  error.code = "SYNC_STOPPED";
  error.rowsCopied = rowsCopied;
  return error;
}

async function handleControl(job: SyncJobState, rowsCopied = 0) {
  if (job.stopRequested) {
    throw stopError(rowsCopied);
  }
  await awaitIfPaused(job);
  if (job.stopRequested) {
    throw stopError(rowsCopied);
  }
}

async function copyClickHouseTable(
  sourceCfg: Partial<DbConfig>,
  targetCfg: Partial<DbConfig>,
  dbName: string,
  tableName: string,
  job: SyncJobState,
  batchSize: number
): Promise<SyncResult> {
  const started = Date.now();
  const source = normalizeConfig(sourceCfg);
  const target = normalizeConfig(targetCfg);
  const qFull = `${quoteIdent(dbName)}.${quoteIdent(tableName)}`;
  const created = await chQuery<{ statement: string }>(source, `SHOW CREATE TABLE ${qFull}`);
  const statement = created[0] && created[0].statement;
  if (!statement) {
    throw new Error("无法获取表 " + tableName + " 的创建语句");
  }
  await chCommand(target, `DROP TABLE IF EXISTS ${qFull}`);
  await chCommand(target, rewriteCreateTable(statement, dbName, tableName));
  if (job.syncMode === "structure") {
    return {
      databaseName: dbName,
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
      await chInsert(target, dbName, tableName, batch);
      total += batch.length;
      batch = [];
      const running = job.running.get(keyOf(dbName, tableName));
      if (running) {
        running.rowsCopied = total;
        refreshMessage(job);
      }
      await handleControl(job, total);
    }
  }
  if (batch.length) {
    await chInsert(target, dbName, tableName, batch);
    total += batch.length;
  }
  return {
    databaseName: dbName,
    tableName,
    success: true,
    outcome: "success",
    message: "克隆成功",
    rowsCopied: total,
    timeMs: Date.now() - started,
  };
}

async function copyMysqlTable(
  sourceCfg: Partial<DbConfig>,
  targetCfg: Partial<DbConfig>,
  dbName: string,
  tableName: string,
  job: SyncJobState,
  batchSize: number
): Promise<SyncResult> {
  const started = Date.now();
  const source = await getPool(Object.assign({}, sourceCfg, { database: dbName })).getConnection();
  const target = await getPool(Object.assign({}, targetCfg, { database: dbName })).getConnection();
  const qTable = quoteIdent(tableName);
  try {
    await target.query("SET FOREIGN_KEY_CHECKS = 0");
    const createSql = await getCreateSql(source, tableName);
    await target.query(`DROP TABLE IF EXISTS ${qTable}`);
    await target.query(createSql);
    if (job.syncMode === "structure") {
      return {
        databaseName: dbName,
        tableName,
        success: true,
        outcome: "success",
        message: "表结构已重建（空表）",
        rowsCopied: 0,
        timeMs: Date.now() - started,
      };
    }
    const columns = await getColumns(source, dbName, tableName);
    if (!columns.length) {
      return {
        databaseName: dbName,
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
    const [rows] = await source.query(`SELECT ${colList} FROM ${qTable}`);
    let batch: unknown[][] = [];
    let total = 0;
    for (const row of rows as Record<string, unknown>[]) {
      batch.push(columns.map((c) => serializeMysqlCell(row[c])));
      if (batch.length >= batchSize) {
        const valuesSql =
          `INSERT INTO ${qTable} (${colList}) VALUES ` +
          batch.map(() => "(" + placeholders + ")").join(", ");
        await target.query(valuesSql, batch.flat());
        total += batch.length;
        batch = [];
        const running = job.running.get(keyOf(dbName, tableName));
        if (running) {
          running.rowsCopied = total;
          refreshMessage(job);
        }
        await handleControl(job, total);
      }
    }
    if (batch.length) {
      const valuesSql =
        `INSERT INTO ${qTable} (${colList}) VALUES ` +
        batch.map(() => "(" + placeholders + ")").join(", ");
      await target.query(valuesSql, batch.flat());
      total += batch.length;
    }
    return {
      databaseName: dbName,
      tableName,
      success: true,
      outcome: "success",
      message: "克隆成功",
      rowsCopied: total,
      timeMs: Date.now() - started,
    };
  } finally {
    await target.query("SET FOREIGN_KEY_CHECKS = 1").catch(() => {});
    source.release();
    target.release();
  }
}

async function syncOneTable(
  sourceCfg: Partial<DbConfig>,
  targetCfg: Partial<DbConfig>,
  task: PendingTable,
  job: SyncJobState,
  batchSize: number
) {
  const { databaseName: dbName, tableName, estimatedRows } = task;
  await awaitIfPaused(job);
  if (job.stopRequested) {
    const result: SyncResult = {
      databaseName: dbName,
      tableName,
      success: false,
      outcome: "canceled",
      message: "已取消（未开始）",
      rowsCopied: 0,
      timeMs: 0,
    };
    job.results.push(result);
    refreshMessage(job);
    return result;
  }
  const startedAt = Date.now();
  job.running.set(keyOf(dbName, tableName), {
    databaseName: dbName,
    tableName,
    rowsCopied: 0,
    estimatedRows,
    startedAt,
  });
  refreshMessage(job);
  try {
    const copy = normalizeEngine(sourceCfg.engine) === "clickhouse" ? copyClickHouseTable : copyMysqlTable;
    const result = await copy(sourceCfg, targetCfg, dbName, tableName, job, batchSize);
    job.running.delete(keyOf(dbName, tableName));
    job.results.push(result);
    refreshMessage(job);
    return result;
  } catch (e) {
    const runningSnap = job.running.get(keyOf(dbName, tableName));
    job.running.delete(keyOf(dbName, tableName));
    const err = e as { code?: string; rowsCopied?: number; message?: string };
    const isStopped = err.code === "SYNC_STOPPED";
    const result: SyncResult = {
      databaseName: dbName,
      tableName,
      success: false,
      outcome: isStopped ? "canceled" : "failed",
      message: isStopped
        ? "已中断（目标表数据可能不完整，请重新克隆此表）"
        : err.message || "克隆失败",
      rowsCopied: isStopped ? Number(err.rowsCopied ?? runningSnap?.rowsCopied ?? 0) : 0,
      timeMs: Date.now() - startedAt,
    };
    job.results.push(result);
    refreshMessage(job);
    return result;
  }
}

async function runJob(
  job: SyncJobState,
  sourceCfg: Partial<DbConfig>,
  targetCfg: Partial<DbConfig>,
  dbTableMap: Record<string, string[]>,
  estimatedRowsMap: Record<string, number>
) {
  const pending: PendingTable[] = [];
  for (const [dbName, tables] of Object.entries(dbTableMap || {})) {
    await awaitIfPaused(job);
    if (job.stopRequested) {
      (tables || []).forEach((tableName) => {
        job.results.push({
          databaseName: dbName,
          tableName,
          success: false,
          outcome: "canceled",
          message: "已取消（未开始）",
          rowsCopied: 0,
          timeMs: 0,
        });
      });
      continue;
    }
    job.message = "正在准备目标库 " + dbName;
    try {
      await ensureDatabase(targetCfg, dbName);
      (tables || []).forEach((tableName) =>
        pending.push({
          databaseName: dbName,
          tableName,
          estimatedRows: Number(estimatedRowsMap[`${dbName}.${tableName}`] || 0),
        })
      );
    } catch (e) {
      const msg = "目标库创建/连接失败：" + ((e as Error).message || "未知错误");
      (tables || []).forEach((tableName) => {
        job.results.push({
          databaseName: dbName,
          tableName,
          success: false,
          outcome: "failed",
          message: msg,
          rowsCopied: 0,
          timeMs: 0,
        });
      });
    }
  }
  job.totalTables = Object.values(dbTableMap || {}).reduce((sum, tables) => sum + (tables ? tables.length : 0), 0);
  job.pending = pending.slice();
  refreshMessage(job);

  const worker = async () => {
    while (job.pending.length) {
      await awaitIfPaused(job);
      if (job.stopRequested) {
        break;
      }
      const task = job.pending.shift();
      if (!task) {
        break;
      }
      await syncOneTable(sourceCfg, targetCfg, task, job, job.batchSize);
    }
  };

  const workers = [];
  for (let i = 0; i < job.parallelism; i++) {
    workers.push(worker());
  }
  await Promise.all(workers);
  while (job.pending.length) {
    const task = job.pending.shift()!;
    job.results.push({
      databaseName: task.databaseName,
      tableName: task.tableName,
      success: false,
      outcome: "canceled",
      message: "已取消（未开始）",
      rowsCopied: 0,
      timeMs: 0,
    });
  }

  job.running.clear();
  job.finishedAt = Date.now();
  const terminal = computeJobTerminalStatus(job.stopRequested, job.results);
  const summary = summarizeJobProgress(job.totalTables, job.results, []);
  job.status = terminal;

  const modeLabel = job.syncMode === "structure" ? "表结构重建" : "覆盖克隆";
  if (terminal === "stopped") {
    job.message = `已停止：成功 ${summary.succeededTables} 张，失败 ${summary.failedTables} 张，取消 ${summary.canceledTables} 张`;
  } else if (terminal === "success") {
    job.message = `${modeLabel}完成，共成功 ${summary.succeededTables} 张表`;
  } else if (terminal === "partial_failed") {
    job.message = `${modeLabel}部分失败：成功 ${summary.succeededTables} 张，失败 ${summary.failedTables} 张`;
  } else {
    job.message = `${modeLabel}全部失败（共 ${summary.failedTables} 张表），请展开下方查看失败原因`;
  }
  if (activeJobId === job.id) {
    activeJobId = null;
  }
}

function pruneOldJobs() {
  if (jobs.size <= MAX_JOB_HISTORY) return;
  for (const id of jobs.keys()) {
    if (jobs.size <= MAX_JOB_HISTORY) break;
    if (id === activeJobId || id === lastJobId) continue;
    jobs.delete(id);
  }
}

/** HTTP 立刻返回 jobId；真正跑表放在 setImmediate，避免请求一直挂起 */
function startSync(payload: {
  dbTableMap?: Record<string, string[]>;
  estimatedRowsMap?: Record<string, number>;
  parallelism?: number;
  batchSize?: number;
  syncMode?: SyncMode;
  sourceConfig?: Partial<DbConfig>;
  targetConfig?: Partial<DbConfig>;
}) {
  const existingActive = activeJobId ? jobs.get(activeJobId) : null;
  if (existingActive && ["running", "paused"].includes(existingActive.status)) {
    if (existingActive.stopRequested) {
      throw new Error("上一个克隆任务正在停止收尾中，请稍候片刻再启动新任务");
    }
    throw new Error("已有克隆任务正在执行，请等待完成或停止后再试");
  }
  const dbTableMap = payload.dbTableMap || {};
  const total = Object.values(dbTableMap).reduce((sum, tables) => sum + (tables ? tables.length : 0), 0);
  if (!total) {
    throw new Error("请至少选择一张表");
  }
  const src = normalizeConfig(payload.sourceConfig);
  const tgt = normalizeConfig(payload.targetConfig);
  if (src.engine !== tgt.engine) {
    throw new Error("源库和目标库类型必须相同。当前支持 MySQL→MySQL 或 ClickHouse→ClickHouse");
  }
  if (!src.host || !src.username || !tgt.host || !tgt.username) {
    throw new Error("请先完整填写源库与目标库的主机和用户名");
  }
  if (isSameEndpoint(src, tgt)) {
    throw new Error("源库与目标库指向同一数据库实例，已禁止覆盖克隆以防清空源数据");
  }
  const syncMode: SyncMode = payload.syncMode === "structure" ? "structure" : "full";
  const job = createJob(
    src.engine,
    endpointLabel(src),
    endpointLabel(tgt),
    normalizeParallelism(payload.parallelism || 1),
    normalizeBatchSize(payload.batchSize || 1000),
    syncMode
  );
  job.totalTables = total;
  job.message =
    syncMode === "structure"
      ? `共 ${total} 张表，仅重建空表结构，并行 ${job.parallelism}`
      : `共 ${total} 张表，覆盖结构和数据，并行 ${job.parallelism}，每批 ${job.batchSize} 行`;
  jobs.set(job.id, job);
  activeJobId = job.id;
  lastJobId = job.id;
  pruneOldJobs();
  const estimatedRowsMap = payload.estimatedRowsMap || {};
  setImmediate(() => {
    runJob(job, src, tgt, dbTableMap, estimatedRowsMap).catch((e) => {
      job.finishedAt = Date.now();
      job.status = job.stopRequested ? "stopped" : "failed";
      job.message = job.stopRequested ? "已停止" : "克隆失败: " + (e as Error).message;
      job.running.clear();
      if (activeJobId === job.id) {
        activeJobId = null;
      }
    });
  });
  return { success: true, jobId: job.id, data: snapshot(job) };
}

function getJob(id: string) {
  const job = jobs.get(id);
  if (!job) {
    return fail("克隆任务不存在");
  }
  return ok(snapshot(job));
}

/** UX-06：返回当前运行/暂停中的活动任务（以及最近一次任务），供页面刷新后自动续接。 */
function getActiveJob() {
  const active = activeJobId ? jobs.get(activeJobId) : null;
  const last = lastJobId ? jobs.get(lastJobId) : null;
  return ok({
    activeJob: active ? snapshot(active) : null,
    lastJob: last ? snapshot(last) : null,
  });
}

function pauseJob(id: string) {
  const job = jobs.get(id);
  if (!job || !["running", "paused"].includes(job.status) || job.stopRequested) {
    throw new Error("当前任务不能暂停");
  }
  job.pauseRequested = true;
  job.status = "paused";
  refreshMessage(job);
  return ok(snapshot(job));
}

function resumeJob(id: string) {
  const job = jobs.get(id);
  if (!job || (!job.pauseRequested && job.status !== "paused")) {
    throw new Error("当前没有暂停的任务");
  }
  if (job.stopRequested) {
    throw new Error("任务已在停止中");
  }
  job.pauseRequested = false;
  job.status = "running";
  refreshMessage(job);
  return ok(snapshot(job));
}

function stopJob(id: string) {
  const job = jobs.get(id);
  if (!job || !["running", "paused"].includes(job.status)) {
    throw new Error("当前任务不能停止");
  }
  job.stopRequested = true;
  job.pauseRequested = false;
  refreshMessage(job);
  return ok(snapshot(job));
}

function wrap(fn: (...args: any[]) => unknown) {
  return async (...args: any[]) => {
    try {
      return await fn(...args);
    } catch (e) {
      return fail(e instanceof Error ? e.message : "操作失败");
    }
  };
}

export default {
  testConnection: wrap(testConnection),
  listDatabases: wrap(listDatabases),
  listTables: wrap(listTables),
  listTablesMulti: wrap(async (body: { sourceConfig?: Partial<DbConfig>; databases?: string[] }) =>
    listTablesMulti(body.sourceConfig || {}, body.databases || [])
  ),
  preflightCheck: wrap(async (body) => preflightCheck(body || {})),
  listAccounts: wrap(async () => listAccounts()),
  saveAccount: wrap(async (account: Record<string, unknown>) => saveAccount(account)),
  deleteAccount: wrap(async (id: string) => deleteAccount(id)),
  startSync: wrap(async (payload) => startSync(payload || {})),
  getJob: wrap(async (id: string) => getJob(id)),
  getActiveJob: wrap(async () => getActiveJob()),
  pauseJob: wrap(async (id: string) => pauseJob(id)),
  resumeJob: wrap(async (id: string) => resumeJob(id)),
  stopJob: wrap(async (id: string) => stopJob(id)),
};
