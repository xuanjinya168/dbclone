/**
 * 服务端业务核心。API 文件只做路由，真正连库、同步、存账号都在这里。
 *
 * 同步模型：
 * 1. startSync 创建 job，丢进内存 Map，立刻返回 jobId（不阻塞 HTTP）
 * 2. setImmediate 里用 N 个 worker 并行 copy 表
 * 3. 前端拿 jobId 轮询 getJob 看进度
 * 4. 同一时刻只允许一个 running/paused 任务（activeJobId）
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import { chCommand, chInsert, chListDatabases, chListTables, chQuery, rewriteCreateTable } from "./clickhouse";

const SYSTEM_DBS = new Set(["information_schema", "mysql", "performance_schema", "sys"]);
// 连接池按 host:port:user:database 复用，避免每张表都新建连接
const pools = new Map<string, mysql.Pool>();
const jobs = new Map<string, SyncJobState>();
let activeJobId: string | null = null;

const ACCOUNT_FILE = path.resolve(fileURLToPath(new URL("../../data/db-accounts.json", import.meta.url)));

type Engine = "mysql" | "clickhouse";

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
};

type SyncResult = {
  databaseName: string;
  tableName: string;
  success: boolean;
  rowsCopied: number;
  timeMs: number;
  message: string;
};

type SyncMode = "full" | "structure";

type SyncJobState = {
  id: string;
  status: string;
  message: string;
  pauseRequested: boolean;
  stopRequested: boolean;
  totalTables: number;
  parallelism: number;
  batchSize: number;
  syncMode: SyncMode;
  running: Map<string, RunningTable>;
  results: SyncResult[];
};

function engineOf(config: Partial<DbConfig> = {}): Engine {
  return config.engine === "clickhouse" ? "clickhouse" : "mysql";
}

function normalizeConfig(config: Partial<DbConfig> = {}): DbConfig {
  const engine = engineOf(config);
  return {
    engine,
    host: String(config.host || "").trim(),
    port: Number(config.port || (engine === "clickhouse" ? 8123 : 3306)),
    username: String(config.username || "").trim(),
    password: config.password == null ? "" : String(config.password),
    database: config.database ? String(config.database) : undefined,
  };
}

function poolKey(config: Partial<DbConfig>) {
  const c = normalizeConfig(config);
  return [c.engine, c.host, c.port, c.username, c.database || ""].join(":");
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
        multipleStatements: false,
      })
    );
  }
  return pools.get(key)!;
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

async function testConnection(config: Partial<DbConfig>) {
  try {
    const c = normalizeConfig(config);
    if (c.engine === "clickhouse") {
      await chQuery(c, "SELECT 1");
      return { success: true, message: "连接成功" };
    }
    await withConn(c, async (conn) => {
      await conn.query("SELECT 1");
    });
    return { success: true, message: "连接成功" };
  } catch {
    return { success: false, message: "连接失败，请检查配置" };
  }
}

async function listDatabases(config: Partial<DbConfig>) {
  const c = normalizeConfig(config);
  if (c.engine === "clickhouse") {
    return ok(await chListDatabases(c));
  }
  const rows = await withConn(c, async (conn) => {
    const [result] = await conn.query("SHOW DATABASES");
    return result as Record<string, string>[];
  });
  return ok(
    rows
      .map((row) => row.Database || Object.values(row)[0])
      .filter((name) => name && !SYSTEM_DBS.has(name))
  );
}

async function listTables(config: Partial<DbConfig>) {
  const c = normalizeConfig(config);
  if (c.engine === "clickhouse") {
    return ok(await chListTables(c, c.database || ""));
  }
  const rows = await withConn(c, async (conn) => {
    const [result] = await conn.query(
      "SELECT TABLE_NAME, TABLE_ROWS, ENGINE, TABLE_COMMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'",
      [c.database]
    );
    return result as { TABLE_NAME: string; TABLE_ROWS: number; ENGINE: string; TABLE_COMMENT: string }[];
  });
  return ok(
    rows.map((row) => ({
      tableName: row.TABLE_NAME,
      rowCount: Number(row.TABLE_ROWS || 0),
      engine: row.ENGINE,
      comment: row.TABLE_COMMENT,
    }))
  );
}

async function listTablesMulti(sourceConfig: Partial<DbConfig>, databases: string[]) {
  const data: Record<string, unknown> = {};
  for (const dbName of databases || []) {
    const res = await listTables(Object.assign({}, sourceConfig, { database: dbName }));
    if (!res.success) {
      throw new Error(String(res.message || "未知错误"));
    }
    data[dbName] = res.data;
  }
  return ok(data);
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
  const engine = account.engine === "clickhouse" ? "clickhouse" : "mysql";
  const item = {
    id: account.id || crypto.randomUUID(),
    name: String(account.name).trim(),
    engine,
    host: String(account.host).trim(),
    port: Number(account.port || (engine === "clickhouse" ? 8123 : 3306)),
    username: String(account.username).trim(),
    password: account.password == null ? "" : String(account.password),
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
    return { success: false, message: "账号不存在" };
  }
  writeAccounts(next);
  return { success: true, message: "已删除" };
}

/** 给前端的只读快照。running 是 Map，这里转成数组方便 JSON 序列化 */
function snapshot(job: SyncJobState) {
  return {
    id: job.id,
    status: job.status,
    message: job.message,
    totalTables: job.totalTables,
    finishedTables: job.results.length,
    parallelism: job.parallelism,
    batchSize: job.batchSize,
    syncMode: job.syncMode,
    stopRequested: job.stopRequested,
    runningTables: Array.from(job.running.values()).map((item) => Object.assign({}, item)),
    results: job.results.slice(),
  };
}

function refreshMessage(job: SyncJobState) {
  if (job.stopRequested && job.status !== "stopped") {
    job.message = job.running.size ? "正在停止，等待当前批次提交：" + names(job) : "正在停止...";
    return;
  }
  if (job.pauseRequested || job.status === "paused") {
    job.message = job.running.size
      ? "已暂停，当前表批次提交后停下：" + names(job)
      : "已暂停，点击继续后同步剩余表";
    return;
  }
  if (!job.running.size) {
    job.message = "已完成 " + job.results.length + " / " + job.totalTables + " 张表";
    return;
  }
  job.message = "并行同步中 " + job.running.size + " 张：" + names(job);
}

function names(job: SyncJobState) {
  return Array.from(job.running.values())
    .map((item) => item.databaseName + "." + item.tableName + (item.rowsCopied ? "（" + item.rowsCopied + "行）" : ""))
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

function createJob(parallelism: number, batchSize: number, syncMode: SyncMode): SyncJobState {
  return {
    id: crypto.randomUUID(),
    status: "running",
    message: syncMode === "structure" ? "准备同步表结构" : "准备开始同步",
    pauseRequested: false,
    stopRequested: false,
    totalTables: 0,
    parallelism,
    batchSize,
    syncMode,
    running: new Map(),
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
  if (c.engine === "clickhouse") {
    await chCommand(c, "CREATE DATABASE IF NOT EXISTS `" + dbName + "`");
    return;
  }
  await withConn(c, async (conn) => {
    await conn.query(
      "CREATE DATABASE IF NOT EXISTS `" + dbName + "` CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci"
    );
  });
}

async function getCreateSql(conn: mysql.PoolConnection, tableName: string) {
  const [rows] = await conn.query("SHOW CREATE TABLE `" + tableName + "`");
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

function stopError() {
  const error = new Error("STOP") as Error & { code: string };
  error.code = "SYNC_STOPPED";
  return error;
}

/**
 * ClickHouse→ClickHouse：用 SHOW CREATE TABLE 原样建表（含字段注释、表注释、日期类型、ENGINE/ORDER BY），
 * 再按 JSONEachRow 分批拷数据，Date/DateTime 保持字符串往返。
 */
async function copyClickHouseTable(
  sourceCfg: Partial<DbConfig>,
  targetCfg: Partial<DbConfig>,
  dbName: string,
  tableName: string,
  job: SyncJobState,
  batchSize: number
) {
  const started = Date.now();
  const source = normalizeConfig(sourceCfg);
  const target = normalizeConfig(targetCfg);
  const created = await chQuery<{ statement: string }>(
    source,
    "SHOW CREATE TABLE `" + dbName + "`.`" + tableName + "`"
  );
  const statement = created[0] && created[0].statement;
  if (!statement) {
    throw new Error("无法获取表 " + tableName + " 的创建语句");
  }
  await chCommand(target, "DROP TABLE IF EXISTS `" + dbName + "`.`" + tableName + "`");
  await chCommand(target, rewriteCreateTable(statement, dbName, tableName));
  if (job.syncMode === "structure") {
    return {
      databaseName: dbName,
      tableName,
      success: true,
      message: "表结构已同步",
      rowsCopied: 0,
      timeMs: Date.now() - started,
    };
  }
  const rows = await chQuery<Record<string, unknown>>(
    source,
    "SELECT * FROM `" + dbName + "`.`" + tableName + "`"
  );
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
      await handleControl(job);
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
    message: "同步成功",
    rowsCopied: total,
    timeMs: Date.now() - started,
  };
}

/**
 * 单表覆盖同步：目标先 DROP 再按源库 CREATE。
 * full 模式再按 batchSize 分批 INSERT；structure 模式到建表为止，目标表是空的。
 * 每写完一批检查一次暂停/停止，所以点停止不会在语句中间硬切。
 */
async function copyMysqlTable(
  sourceCfg: Partial<DbConfig>,
  targetCfg: Partial<DbConfig>,
  dbName: string,
  tableName: string,
  job: SyncJobState,
  batchSize: number
) {
  const started = Date.now();
  const source = await getPool(Object.assign({}, sourceCfg, { database: dbName })).getConnection();
  const target = await getPool(Object.assign({}, targetCfg, { database: dbName })).getConnection();
  try {
    await target.query("SET FOREIGN_KEY_CHECKS = 0");
    const createSql = await getCreateSql(source, tableName);
    await target.query("DROP TABLE IF EXISTS `" + tableName + "`");
    await target.query(createSql);
    if (job.syncMode === "structure") {
      return {
        databaseName: dbName,
        tableName,
        success: true,
        message: "表结构已同步",
        rowsCopied: 0,
        timeMs: Date.now() - started,
      };
    }
    const columns = await getColumns(source, dbName, tableName);
    if (!columns.length) {
      return { databaseName: dbName, tableName, success: true, message: "同步成功", rowsCopied: 0, timeMs: Date.now() - started };
    }
    const colList = columns.map((c) => "`" + c + "`").join(", ");
    const placeholders = columns.map(() => "?").join(", ");
    const [rows] = await source.query("SELECT " + colList + " FROM `" + tableName + "`");
    let batch: unknown[][] = [];
    let total = 0;
    for (const row of rows as Record<string, unknown>[]) {
      batch.push(columns.map((c) => row[c]));
      if (batch.length >= batchSize) {
        const valuesSql =
          "INSERT INTO `" +
          tableName +
          "` (" +
          colList +
          ") VALUES " +
          batch.map(() => "(" + placeholders + ")").join(", ");
        await target.query(valuesSql, batch.flat());
        total += batch.length;
        batch = [];
        const running = job.running.get(keyOf(dbName, tableName));
        if (running) {
          running.rowsCopied = total;
          refreshMessage(job);
        }
        await handleControl(job);
      }
    }
    if (batch.length) {
      const valuesSql =
        "INSERT INTO `" +
        tableName +
        "` (" +
        colList +
        ") VALUES " +
        batch.map(() => "(" + placeholders + ")").join(", ");
      await target.query(valuesSql, batch.flat());
      total += batch.length;
    }
    return {
      databaseName: dbName,
      tableName,
      success: true,
      message: "同步成功",
      rowsCopied: total,
      timeMs: Date.now() - started,
    };
  } finally {
    source.release();
    target.release();
  }
}

async function handleControl(job: SyncJobState) {
  if (job.stopRequested) {
    throw stopError();
  }
  await awaitIfPaused(job);
  if (job.stopRequested) {
    throw stopError();
  }
}

async function syncOneTable(
  sourceCfg: Partial<DbConfig>,
  targetCfg: Partial<DbConfig>,
  dbName: string,
  tableName: string,
  job: SyncJobState,
  batchSize: number
) {
  await awaitIfPaused(job);
  if (job.stopRequested) {
    const result = { databaseName: dbName, tableName, success: false, message: "已取消", rowsCopied: 0, timeMs: 0 };
    job.results.push(result);
    refreshMessage(job);
    return result;
  }
  job.running.set(keyOf(dbName, tableName), { databaseName: dbName, tableName, rowsCopied: 0 });
  refreshMessage(job);
  try {
    const copy = engineOf(sourceCfg) === "clickhouse" ? copyClickHouseTable : copyMysqlTable;
    const result = await copy(sourceCfg, targetCfg, dbName, tableName, job, batchSize);
    job.running.delete(keyOf(dbName, tableName));
    job.results.push(result);
    refreshMessage(job);
    return result;
  } catch (e) {
    job.running.delete(keyOf(dbName, tableName));
    const result = {
      databaseName: dbName,
      tableName,
      success: false,
      message: (e as { code?: string }).code === "SYNC_STOPPED" ? "已停止，目标表数据可能不完整" : (e as Error).message,
      rowsCopied: 0,
      timeMs: 0,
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
  dbTableMap: Record<string, string[]>
) {
  const pending: [string, string][] = [];
  for (const [dbName, tables] of Object.entries(dbTableMap || {})) {
    job.message = "正在准备目标库 " + dbName;
    try {
      await ensureDatabase(targetCfg, dbName);
      (tables || []).forEach((tableName) => pending.push([dbName, tableName]));
    } catch (e) {
      (tables || []).forEach((tableName) => {
        job.results.push({
          databaseName: dbName,
          tableName,
          success: false,
          message: "数据库创建/连接失败: " + (e as Error).message,
          rowsCopied: 0,
          timeMs: 0,
        });
      });
    }
  }
  job.totalTables = Object.values(dbTableMap || {}).reduce((sum, tables) => sum + (tables ? tables.length : 0), 0);
  refreshMessage(job);

  const queue = pending.slice();
  const worker = async () => {
    while (queue.length) {
      await awaitIfPaused(job);
      if (job.stopRequested) {
        break;
      }
      const task = queue.shift();
      if (!task) {
        break;
      }
      await syncOneTable(sourceCfg, targetCfg, task[0], task[1], job, job.batchSize);
    }
  };

  const workers = [];
  for (let i = 0; i < job.parallelism; i++) {
    workers.push(worker());
  }
  await Promise.all(workers);
  while (queue.length) {
    const task = queue.shift()!;
    job.results.push({
      databaseName: task[0],
      tableName: task[1],
      success: false,
      message: "已取消",
      rowsCopied: 0,
      timeMs: 0,
    });
  }
  if (job.stopRequested) {
    job.status = "stopped";
    job.message = "已停止，完成 " + job.results.length + " / " + job.totalTables + " 张表";
  } else {
    job.status = "success";
    job.message =
      (job.syncMode === "structure" ? "表结构同步完成，共 " : "同步完成，共 ") + job.results.length + " 张表";
  }
  job.running.clear();
  activeJobId = null;
}

/** HTTP 立刻返回 jobId；真正跑表放在 setImmediate，避免请求一直挂起 */
function startSync(payload: {
  dbTableMap?: Record<string, string[]>;
  parallelism?: number;
  batchSize?: number;
  syncMode?: SyncMode;
  sourceConfig?: Partial<DbConfig>;
  targetConfig?: Partial<DbConfig>;
}) {
  if (
    activeJobId &&
    jobs.get(activeJobId) &&
    ["running", "paused"].includes(jobs.get(activeJobId)!.status) &&
    !jobs.get(activeJobId)!.stopRequested
  ) {
    throw new Error("已有同步任务正在执行，请等待完成或停止后再试");
  }
  const dbTableMap = payload.dbTableMap || {};
  const total = Object.values(dbTableMap).reduce((sum, tables) => sum + (tables ? tables.length : 0), 0);
  if (!total) {
    throw new Error("请至少选择一张表");
  }
  const srcEngine = engineOf(payload.sourceConfig);
  const tgtEngine = engineOf(payload.targetConfig);
  if (srcEngine !== tgtEngine) {
    throw new Error("源库和目标库类型必须相同。当前支持 MySQL→MySQL 或 ClickHouse→ClickHouse");
  }
  const syncMode: SyncMode = payload.syncMode === "structure" ? "structure" : "full";
  const job = createJob(normalizeParallelism(payload.parallelism || 1), normalizeBatchSize(payload.batchSize || 1000), syncMode);
  job.totalTables = total;
  job.message =
    syncMode === "structure"
      ? "共 " + total + " 张表，仅同步结构，并行 " + job.parallelism
      : "共 " + total + " 张表，并行 " + job.parallelism + "，每批 " + job.batchSize + " 行";
  jobs.set(job.id, job);
  activeJobId = job.id;
  setImmediate(() => {
    runJob(job, payload.sourceConfig || {}, payload.targetConfig || {}, dbTableMap).catch((e) => {
      job.status = job.stopRequested ? "stopped" : "failed";
      job.message = job.stopRequested ? "已停止" : "同步失败: " + e.message;
      activeJobId = null;
    });
  });
  return { success: true, jobId: job.id, data: snapshot(job) };
}

function getJob(id: string) {
  const job = jobs.get(id);
  if (!job) {
    return fail("同步任务不存在");
  }
  return ok(snapshot(job));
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
  listAccounts: wrap(async () => listAccounts()),
  saveAccount: wrap(async (account: Record<string, unknown>) => saveAccount(account)),
  deleteAccount: wrap(async (id: string) => deleteAccount(id)),
  startSync: wrap(async (payload) => startSync(payload)),
  getJob: wrap(async (id: string) => getJob(id)),
  pauseJob: wrap(async (id: string) => pauseJob(id)),
  resumeJob: wrap(async (id: string) => resumeJob(id)),
  stopJob: wrap(async (id: string) => stopJob(id)),
};
