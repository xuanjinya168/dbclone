export type Side = "source" | "target";

export type DbConfig = {
  host: string;
  port: number;
  username: string;
  password: string;
};

export type DbAccount = DbConfig & {
  id: string;
  name: string;
};

export type TableInfo = {
  tableName: string;
  rowCount: number;
};

export type SyncJob = {
  id: string;
  status: "running" | "paused" | "success" | "failed" | "stopped";
  message: string;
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
