/** 页面上的左右两张连接卡片：源库 / 目标库 */
export type Side = "source" | "target";

export type DbEngine = "mysql" | "clickhouse";

/** 连库所需的最小配置，对应表单里的引擎、主机、端口、用户名、密码 */
export type DbConfig = {
  engine: DbEngine;
  host: string;
  port: number;
  username: string;
  password: string;
};

/** 本地保存的常用账号 = 连接配置 + 展示名 */
export type DbAccount = DbConfig & {
  id: string;
  name: string;
};

/** 某个库里的一张表，行数只作参考（information_schema 可能不准） */
export type TableInfo = {
  tableName: string;
  rowCount: number;
};

/** 后端同步任务快照，前端轮询 /api/sync/:id 拿到的就是这个结构 */
export type SyncJob = {
  id: string;
  status: "running" | "paused" | "success" | "failed" | "stopped";
  message: string;
  syncMode?: "full" | "structure";
  totalTables: number;
  finishedTables: number;
  runningTables: { databaseName: string; tableName: string; rowsCopied: number }[];
  results: {
    databaseName: string;
    tableName: string;
    success: boolean;
    rowsCopied: number;
    timeMs: number;
    message: string;
  }[];
};

/** 进度表格一行。把「已完成 + 正在跑」拼成同一张表方便展示 */
export type JobRow = {
  key: string;
  databaseName: string;
  tableName: string;
  status: string;
  statusColor: "success" | "error" | "warning" | "info" | "neutral";
  rowsCopied: number;
  time: string;
  message: string;
};

export type ToastColor = "success" | "error" | "warning" | "info";
