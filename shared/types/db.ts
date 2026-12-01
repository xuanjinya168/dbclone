/**
 * 前后端共享的唯一领域类型与 API 契约真源（Single Source of Truth）。
 * 禁止在 app/ 和 server/ 中各自重复定义同一份结构。
 */

export type DbEngine = "mysql" | "clickhouse";

/** 账号环境标签，用于区分本地 / 测试 / 预发 / 生产风险等级 */
export type AccountEnv = "local" | "test" | "staging" | "prod";

export type CloneMode = "full" | "structure";

/** 连库所需的最小配置 */
export type DbConfig = {
  engine: DbEngine;
  host: string;
  port: number;
  username: string;
  password: string;
  database?: string;
};

/** 本地保存的常用账号 = 连接配置 + 展示名 + 可选环境标签 */
export type DbAccount = Omit<DbConfig, "database"> & {
  id: string;
  name: string;
  env?: AccountEnv;
};

/** 源库一张表的基础元数据 */
export type TableInfo = {
  tableName: string;
  rowCount: number;
  engine?: string;
  comment?: string;
};

/** 单个库在目标端的影响面预检结果 */
export type PreflightDbImpact = {
  databaseName: string;
  existsOnTarget: boolean;
  overwriteTables: string[];
  createTables: string[];
};

/** 执行前预检报告（POST /api/preflight） */
export type PreflightReport = {
  engine: DbEngine;
  sourceLabel: string;
  targetLabel: string;
  summary: {
    totalDbs: number;
    newDbs: string[];
    existingDbs: string[];
    totalTables: number;
    overwriteCount: number;
    createCount: number;
  };
  perDb: PreflightDbImpact[];
};

export type TableOutcome = "success" | "failed" | "canceled";
export type SyncJobStatus = "running" | "paused" | "success" | "partial_failed" | "failed" | "stopped";

export type RunningTableSnapshot = {
  databaseName: string;
  tableName: string;
  rowsCopied: number;
  estimatedRows?: number;
  startedAt?: number;
};

export type PendingTableSnapshot = {
  databaseName: string;
  tableName: string;
  estimatedRows?: number;
};

export type SyncResultSnapshot = {
  databaseName: string;
  tableName: string;
  success: boolean;
  outcome: TableOutcome;
  rowsCopied: number;
  timeMs: number;
  message: string;
};

/** 服务端克隆任务快照（GET /api/sync/:id & GET /api/sync/active） */
export type SyncJob = {
  id: string;
  engine?: DbEngine;
  sourceLabel?: string;
  targetLabel?: string;
  status: SyncJobStatus;
  message: string;
  syncMode: CloneMode;
  totalTables: number;
  finishedTables: number;
  succeededTables: number;
  failedTables: number;
  canceledTables: number;
  totalRowsCopied: number;
  percent: number;
  elapsedMs: number;
  parallelism?: number;
  batchSize?: number;
  stopRequested?: boolean;
  runningTables: RunningTableSnapshot[];
  pendingTables?: PendingTableSnapshot[];
  results: SyncResultSnapshot[];
};

/** 统一 API 响应包装 */
export type ApiResponse<T = undefined> = {
  success: boolean;
  message?: string;
  data?: T;
  jobId?: string;
};
