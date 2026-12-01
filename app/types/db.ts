/**
 * 前端专用视图类型；所有领域与 API 契约类型统一由 shared/types/db.ts 导出。
 */
export type {
  AccountEnv,
  ApiResponse,
  CloneMode,
  DbAccount,
  DbConfig,
  DbEngine,
  PendingTableSnapshot,
  PreflightDbImpact,
  PreflightReport,
  RunningTableSnapshot,
  SyncJob,
  SyncJobStatus,
  SyncResultSnapshot,
  TableInfo,
  TableOutcome,
} from "#shared/types/db";

/** 页面上的左右两张连接卡片：源库（只读） / 目标库（覆盖写入） */
export type Side = "source" | "target";

/** 结构化连接状态 */
export type ConnStatus = {
  state: "idle" | "testing" | "ok" | "error" | "stale";
  message: string;
};

export type JobRowFilter = "all" | "active" | "failed" | "success" | "canceled";

/** 执行监控表格的一行视图模型 */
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
