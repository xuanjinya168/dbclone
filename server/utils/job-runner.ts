/**
 * 覆盖克隆预检与多 Worker 任务调度器（Clean Architecture 核心用例层）。
 * 只依赖 DbAdapter 抽象接口与纯函数 guard.ts，不耦合具体数据库驱动，可直接注入 Mock Adapter 跑单测。
 */
import crypto from "node:crypto";
import type {
  CloneMode,
  DbConfig,
  DbEngine,
  PendingTableSnapshot,
  PreflightDbImpact,
  PreflightReport,
  RunningTableSnapshot,
  SyncJob,
  SyncJobStatus,
  SyncResultSnapshot,
} from "../../shared/types/db.ts";
import {
  formatEndpoint,
  isSameEndpoint,
  normalizeDbConfig,
} from "../../shared/utils/endpoint.ts";
import {
  computeJobTerminalStatus,
  formatConnError,
  summarizeJobProgress,
} from "./guard.ts";
import type { AdapterResolver } from "./adapters/types.ts";

const MAX_JOB_HISTORY = 20;

type SyncJobState = {
  id: string;
  engine: DbEngine;
  sourceLabel: string;
  targetLabel: string;
  status: SyncJobStatus;
  message: string;
  pauseRequested: boolean;
  stopRequested: boolean;
  totalTables: number;
  parallelism: number;
  batchSize: number;
  syncMode: CloneMode;
  startedAt: number;
  finishedAt: number | null;
  running: Map<string, RunningTableSnapshot>;
  pending: PendingTableSnapshot[];
  results: SyncResultSnapshot[];
};

export type PreflightPayload = {
  sourceConfig?: Partial<DbConfig>;
  targetConfig?: Partial<DbConfig>;
  dbTableMap?: Record<string, string[]>;
};

export type StartSyncPayload = {
  dbTableMap?: Record<string, string[]>;
  estimatedRowsMap?: Record<string, number>;
  parallelism?: number;
  batchSize?: number;
  syncMode?: CloneMode;
  sourceConfig?: Partial<DbConfig>;
  targetConfig?: Partial<DbConfig>;
};

function normalizeParallelism(n?: number): number {
  const value = Number(n || 1);
  if (value < 1) return 1;
  return Math.min(value, 8);
}

function normalizeBatchSize(n?: number): number {
  const value = Number(n || 1000);
  if (value <= 0) return 1000;
  if (value < 100) return 100;
  return Math.min(value, 10000);
}

function tableKey(db: string, table: string): string {
  return `${db}.${table}`;
}

function stopError(rowsCopied = 0): Error & { code: string; rowsCopied: number } {
  const error = new Error("STOP") as Error & { code: string; rowsCopied: number };
  error.code = "SYNC_STOPPED";
  error.rowsCopied = rowsCopied;
  return error;
}

export function createJobRunner(resolveAdapter: AdapterResolver) {
  const jobs = new Map<string, SyncJobState>();
  let activeJobId: string | null = null;
  let lastJobId: string | null = null;

  function formatRunningNames(job: SyncJobState): string {
    return Array.from(job.running.values())
      .map(
        (item) =>
          `${item.databaseName}.${item.tableName}` +
          (item.rowsCopied ? `（${item.rowsCopied.toLocaleString("en-US")}行）` : "")
      )
      .join("，");
  }

  function refreshMessage(job: SyncJobState) {
    if (job.stopRequested && job.status !== "stopped") {
      job.message = job.running.size ? `正在等待本批提交后停止：${formatRunningNames(job)}` : "正在停止...";
      return;
    }
    if (job.pauseRequested || job.status === "paused") {
      job.message = job.running.size
        ? `已暂停，当前表批次提交后停下：${formatRunningNames(job)}`
        : "已暂停，点击继续后克隆剩余表";
      return;
    }
    const summary = summarizeJobProgress(job.totalTables, job.results, Array.from(job.running.values()));
    if (!job.running.size) {
      job.message = `已处理 ${summary.completedTables} / ${job.totalTables} 张表`;
      return;
    }
    job.message = `并行克隆中 ${job.running.size} 张：${formatRunningNames(job)}`;
  }

  function snapshot(job: SyncJobState): SyncJob {
    const runningTables = Array.from(job.running.values()).map((item) => ({ ...item }));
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

  async function awaitIfPaused(job: SyncJobState) {
    while (job.pauseRequested && !job.stopRequested) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  async function checkControl(job: SyncJobState, rowsCopied: number) {
    if (job.stopRequested) throw stopError(rowsCopied);
    await awaitIfPaused(job);
    if (job.stopRequested) throw stopError(rowsCopied);
  }

  function pruneOldJobs() {
    if (jobs.size <= MAX_JOB_HISTORY) return;
    for (const id of jobs.keys()) {
      if (jobs.size <= MAX_JOB_HISTORY) break;
      if (id === activeJobId || id === lastJobId) continue;
      jobs.delete(id);
    }
  }

  /** UX-01 & UX-08：执行前目标库连通性与已有表影响面预检 */
  async function preflightCheck(payload: PreflightPayload): Promise<PreflightReport> {
    const src = normalizeDbConfig(payload.sourceConfig);
    const tgt = normalizeDbConfig(payload.targetConfig);
    const entries = Object.entries(payload.dbTableMap || {}).filter(
      ([, tables]) => Array.isArray(tables) && tables.length > 0
    );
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

    const adapter = resolveAdapter(tgt.engine);
    let targetDbs: Set<string>;
    try {
      targetDbs = new Set(await adapter.listDatabases(tgt));
    } catch (e) {
      adapter.invalidate(tgt);
      throw new Error("目标库连接预检失败：" + formatConnError(e, tgt.host, tgt.port));
    }

    const newDbs: string[] = [];
    const existingDbs: string[] = [];
    let overwriteCount = 0;
    let createCount = 0;
    const perDb: PreflightDbImpact[] = [];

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
      const existingList = await adapter.listTables(tgt, dbName);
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

    return {
      engine: src.engine,
      sourceLabel: formatEndpoint(src),
      targetLabel: formatEndpoint(tgt),
      summary: {
        totalDbs: entries.length,
        newDbs,
        existingDbs,
        totalTables: overwriteCount + createCount,
        overwriteCount,
        createCount,
      },
      perDb,
    };
  }

  async function syncOneTable(
    source: DbConfig,
    target: DbConfig,
    task: PendingTableSnapshot,
    job: SyncJobState
  ): Promise<SyncResultSnapshot> {
    const { databaseName, tableName, estimatedRows = 0 } = task;
    await awaitIfPaused(job);
    if (job.stopRequested) {
      const canceled: SyncResultSnapshot = {
        databaseName,
        tableName,
        success: false,
        outcome: "canceled",
        message: "已取消（未开始）",
        rowsCopied: 0,
        timeMs: 0,
      };
      job.results.push(canceled);
      refreshMessage(job);
      return canceled;
    }

    const startedAt = Date.now();
    const key = tableKey(databaseName, tableName);
    job.running.set(key, {
      databaseName,
      tableName,
      rowsCopied: 0,
      estimatedRows,
      startedAt,
    });
    refreshMessage(job);

    const adapter = resolveAdapter(source.engine);
    try {
      const result = await adapter.copyTable({
        source,
        target,
        databaseName,
        tableName,
        syncMode: job.syncMode,
        batchSize: job.batchSize,
        hooks: {
          onProgress(rowsCopied) {
            const running = job.running.get(key);
            if (running) {
              running.rowsCopied = rowsCopied;
              refreshMessage(job);
            }
          },
          checkControl(rowsCopied) {
            return checkControl(job, rowsCopied);
          },
        },
      });
      job.running.delete(key);
      job.results.push(result);
      refreshMessage(job);
      return result;
    } catch (e) {
      const runningSnap = job.running.get(key);
      job.running.delete(key);
      const err = e as { code?: string; rowsCopied?: number; message?: string };
      const isStopped = err.code === "SYNC_STOPPED";
      const failed: SyncResultSnapshot = {
        databaseName,
        tableName,
        success: false,
        outcome: isStopped ? "canceled" : "failed",
        message: isStopped
          ? "已中断（目标表数据可能不完整，请重新克隆此表）"
          : err.message || "克隆失败",
        rowsCopied: isStopped ? Number(err.rowsCopied ?? runningSnap?.rowsCopied ?? 0) : 0,
        timeMs: Date.now() - startedAt,
      };
      job.results.push(failed);
      refreshMessage(job);
      return failed;
    }
  }

  async function runJob(
    job: SyncJobState,
    source: DbConfig,
    target: DbConfig,
    dbTableMap: Record<string, string[]>,
    estimatedRowsMap: Record<string, number>
  ) {
    const adapter = resolveAdapter(source.engine);
    const pending: PendingTableSnapshot[] = [];

    for (const [dbName, tables] of Object.entries(dbTableMap)) {
      await awaitIfPaused(job);
      if (job.stopRequested) {
        for (const tableName of tables || []) {
          job.results.push({
            databaseName: dbName,
            tableName,
            success: false,
            outcome: "canceled",
            message: "已取消（未开始）",
            rowsCopied: 0,
            timeMs: 0,
          });
        }
        continue;
      }
      job.message = `正在准备目标库 ${dbName}`;
      try {
        await adapter.ensureDatabase(target, dbName);
        for (const tableName of tables || []) {
          pending.push({
            databaseName: dbName,
            tableName,
            estimatedRows: Number(estimatedRowsMap[tableKey(dbName, tableName)] || 0),
          });
        }
      } catch (e) {
        const msg = `目标库创建/连接失败：${(e as Error).message || "未知错误"}`;
        for (const tableName of tables || []) {
          job.results.push({
            databaseName: dbName,
            tableName,
            success: false,
            outcome: "failed",
            message: msg,
            rowsCopied: 0,
            timeMs: 0,
          });
        }
      }
    }

    job.totalTables = Object.values(dbTableMap).reduce((sum, tables) => sum + (tables ? tables.length : 0), 0);
    job.pending = pending.slice();
    refreshMessage(job);

    const worker = async () => {
      while (job.pending.length) {
        await awaitIfPaused(job);
        if (job.stopRequested) break;
        const task = job.pending.shift();
        if (!task) break;
        await syncOneTable(source, target, task, job);
      }
    };

    const workers: Promise<void>[] = [];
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

  function startSync(payload: StartSyncPayload): { jobId: string; data: SyncJob } {
    const existingActive = activeJobId ? jobs.get(activeJobId) : null;
    if (existingActive && (existingActive.status === "running" || existingActive.status === "paused")) {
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

    const src = normalizeDbConfig(payload.sourceConfig);
    const tgt = normalizeDbConfig(payload.targetConfig);
    if (src.engine !== tgt.engine) {
      throw new Error("源库和目标库类型必须相同。当前支持 MySQL→MySQL 或 ClickHouse→ClickHouse");
    }
    if (!src.host || !src.username || !tgt.host || !tgt.username) {
      throw new Error("请先完整填写源库与目标库的主机和用户名");
    }
    if (isSameEndpoint(src, tgt)) {
      throw new Error("源库与目标库指向同一数据库实例，已禁止覆盖克隆以防清空源数据");
    }

    const syncMode: CloneMode = payload.syncMode === "structure" ? "structure" : "full";
    const parallelism = normalizeParallelism(payload.parallelism);
    const batchSize = normalizeBatchSize(payload.batchSize);
    const job: SyncJobState = {
      id: crypto.randomUUID(),
      engine: src.engine,
      sourceLabel: formatEndpoint(src),
      targetLabel: formatEndpoint(tgt),
      status: "running",
      message:
        syncMode === "structure"
          ? `共 ${total} 张表，仅重建空表结构，并行 ${parallelism}`
          : `共 ${total} 张表，覆盖结构和数据，并行 ${parallelism}，每批 ${batchSize} 行`,
      pauseRequested: false,
      stopRequested: false,
      totalTables: total,
      parallelism,
      batchSize,
      syncMode,
      startedAt: Date.now(),
      finishedAt: null,
      running: new Map(),
      pending: [],
      results: [],
    };

    jobs.set(job.id, job);
    activeJobId = job.id;
    lastJobId = job.id;
    pruneOldJobs();

    const estimatedRowsMap = payload.estimatedRowsMap || {};
    setImmediate(() => {
      runJob(job, src, tgt, dbTableMap, estimatedRowsMap).catch((e) => {
        job.finishedAt = Date.now();
        job.status = job.stopRequested ? "stopped" : "failed";
        job.message = job.stopRequested ? "已停止" : `克隆失败: ${(e as Error).message}`;
        job.running.clear();
        if (activeJobId === job.id) {
          activeJobId = null;
        }
      });
    });

    return { jobId: job.id, data: snapshot(job) };
  }

  function getJob(id: string): SyncJob | null {
    const job = jobs.get(id);
    return job ? snapshot(job) : null;
  }

  function getActiveJob(): { activeJob: SyncJob | null; lastJob: SyncJob | null } {
    const active = activeJobId ? jobs.get(activeJobId) : null;
    const last = lastJobId ? jobs.get(lastJobId) : null;
    return {
      activeJob: active ? snapshot(active) : null,
      lastJob: last ? snapshot(last) : null,
    };
  }

  function pauseJob(id: string): SyncJob {
    const job = jobs.get(id);
    if (!job || (job.status !== "running" && job.status !== "paused") || job.stopRequested) {
      throw new Error("当前任务不能暂停");
    }
    job.pauseRequested = true;
    job.status = "paused";
    refreshMessage(job);
    return snapshot(job);
  }

  function resumeJob(id: string): SyncJob {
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
    return snapshot(job);
  }

  function stopJob(id: string): SyncJob {
    const job = jobs.get(id);
    if (!job || (job.status !== "running" && job.status !== "paused")) {
      throw new Error("当前任务不能停止");
    }
    job.stopRequested = true;
    job.pauseRequested = false;
    refreshMessage(job);
    return snapshot(job);
  }

  return {
    preflightCheck,
    startSync,
    getJob,
    getActiveJob,
    pauseJob,
    resumeJob,
    stopJob,
  };
}
