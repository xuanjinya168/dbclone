/**
 * 数据库引擎适配器契约（Clean Architecture 依赖倒置边界）。
 * 调度器只依赖本接口，不直接依赖 mysql2 或 @clickhouse/client。
 * 新增同构引擎（如 PostgreSQL）只需新增一个适配器文件并注册到 adapters/index.ts。
 */
import type { CloneMode, DbConfig, DbEngine, SyncResultSnapshot, TableInfo } from "../../../shared/types/db.ts";

export type CopyTableHooks = {
  /** 每完成一批写入后汇报累计已拷贝行数 */
  onProgress: (rowsCopied: number) => void;
  /** 每完成一批写入后检查暂停/停止信号；停止时会抛出带 code="SYNC_STOPPED" 的错误 */
  checkControl: (rowsCopied: number) => Promise<void>;
};

export type CopyTableParams = {
  source: DbConfig;
  target: DbConfig;
  databaseName: string;
  tableName: string;
  syncMode: CloneMode;
  batchSize: number;
  hooks: CopyTableHooks;
};

export interface DbAdapter {
  readonly engine: DbEngine;
  testConnection(config: DbConfig): Promise<void>;
  invalidate(config: DbConfig): void;
  listDatabases(config: DbConfig): Promise<string[]>;
  listTables(config: DbConfig, databaseName: string): Promise<TableInfo[]>;
  ensureDatabase(config: DbConfig, databaseName: string): Promise<void>;
  copyTable(params: CopyTableParams): Promise<SyncResultSnapshot>;
}

export type AdapterResolver = (engine: DbEngine) => DbAdapter;
