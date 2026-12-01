/**
 * 数据库引擎适配器注册表。新增引擎时只需在此注册即可，调度器与业务层零改动。
 */
import type { DbEngine } from "../../../shared/types/db.ts";
import { clickhouseAdapter } from "./clickhouse.ts";
import { mysqlAdapter } from "./mysql.ts";
import type { DbAdapter } from "./types.ts";

const REGISTRY: Record<DbEngine, DbAdapter> = {
  mysql: mysqlAdapter,
  clickhouse: clickhouseAdapter,
};

export function getAdapter(engine: DbEngine): DbAdapter {
  return REGISTRY[engine];
}
