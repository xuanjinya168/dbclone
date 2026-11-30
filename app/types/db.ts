/** 页面上的左右两张连接卡片：源库（只读） / 目标库（覆盖写入） */
export type Side = "source" | "target";

export type DbEngine = "mysql" | "clickhouse";

/** 账号环境标签，用于区分本地/测试/预发/生产风险等级（UX-17） */
export type AccountEnv = "local" | "test" | "staging" | "prod";

export type CloneMode = "full" | "structure";

/** 连库所需的最小配置，对应表单里的引擎、主机、端口、用户名、密码 */
export type DbConfig = {
  engine: DbEngine;
  host: string;
  port: number;
  username: string;
  password: string;
};

/** 本地保存的常用账号 = 连接配置 + 展示名 + 可选环境标签 */
export type DbAccount = DbConfig & {
  id: string;
  name: string;
  env?: AccountEnv;
};

/** 结构化连接状态，替代原先靠字符串 includes 判断（UX-03 / UX-10） */
export type ConnStatus = {
  state: "idle" | "testing" | "ok" | "error" | "stale";
  message: string;
};

/** 某个库里的一张表，含服务端查回的行数、引擎与表注释（UX-12） */
export type TableInfo = {
  tableName: string;
  rowCount: number;
  engine?: string;
  comment?: string;
};

/** 执行前预检结果（POST /api/preflight，UX-08） */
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
  perDb: {
    databaseName: string;
    existsOnTarget: boolean;
    overwriteTables: string[];
    createTables: string[];
  }[];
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
  outcome?: TableOutcome;
  rowsCopied: number;
  timeMs: number;
  message: string;
};

/** 后端克隆任务快照，前端轮询 /api/sync/:id 或 /api/sync/active 拿到 */
export type SyncJob = {
  id: string;
  engine?: DbEngine;
  sourceLabel?: string;
  targetLabel?: string;
  status: SyncJobStatus;
  message: string;
  syncMode?: CloneMode;
  totalTables: number;
  finishedTables: number;
  succeededTables?: number;
  failedTables?: number;
  canceledTables?: number;
  totalRowsCopied?: number;
  percent?: number;
  elapsedMs?: number;
  parallelism?: number;
  batchSize?: number;
  stopRequested?: boolean;
  runningTables: RunningTableSnapshot[];
  pendingTables?: PendingTableSnapshot[];
  results: SyncResultSnapshot[];
};

export type JobRowFilter = "all" | "active" | "failed" | "success" | "canceled";

/** 进度表格一行 */
export type JobRow = {
  key: string;
  databaseName: string;
  tableName: string;
  category: "active" | "failed" | "success" | "canceled";
  status: string;
  statusColor: "success" | "error" | "warning" | "info" | "neutral";
  rowsCopied: number;
  rowsLabel: string;
  time: string;
  message: string;
};

export type ToastColor = "success" | "error" | "warning" | "info";
