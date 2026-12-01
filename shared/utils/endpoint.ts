/**
 * 前后端共享的端点归一化与同实例防呆纯函数（Single Source of Truth）。
 * 零外部依赖，支持 Node 原生单测与 Nuxt 前后端共用。
 */
import type { DbConfig, DbEngine } from "../types/db.ts";

export type EndpointLike = {
  engine?: string;
  host?: string;
  port?: number | string;
};

export function normalizeEngine(engine?: string): DbEngine {
  return engine === "clickhouse" ? "clickhouse" : "mysql";
}

export function defaultPortOf(engine: DbEngine): number {
  return engine === "clickhouse" ? 8123 : 3306;
}

/** 归一化主机名，识别 localhost / 127.0.0.1 / ::1 / 0.0.0.0 等价回环地址。 */
export function normalizeHost(host?: string): string {
  const raw = String(host || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (raw === "localhost" || raw === "127.0.0.1" || raw === "::1" || raw === "0.0.0.0") {
    return "<loopback>";
  }
  return raw;
}

/** 规范化连库配置（补默认引擎与默认端口、清理首尾空格）。 */
export function normalizeDbConfig(config: Partial<DbConfig> = {}): DbConfig {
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

/**
 * UX-01 防呆：判断源库与目标库是否指向同一实例。
 * 一旦相同，DROP TABLE 会直接清空源表，必须硬性阻断。
 */
export function isSameEndpoint(source?: EndpointLike, target?: EndpointLike): boolean {
  const srcEngine = normalizeEngine(source?.engine);
  const tgtEngine = normalizeEngine(target?.engine);
  if (srcEngine !== tgtEngine) return false;
  const srcHost = normalizeHost(source?.host);
  const tgtHost = normalizeHost(target?.host);
  if (!srcHost || !tgtHost || srcHost !== tgtHost) return false;
  const srcPort = Number(source?.port || defaultPortOf(srcEngine));
  const tgtPort = Number(target?.port || defaultPortOf(tgtEngine));
  return srcPort === tgtPort;
}

/** 生成用于界面与任务快照展示的 `host:port` 标签。 */
export function formatEndpoint(config?: EndpointLike): string {
  const engine = normalizeEngine(config?.engine);
  const host = String(config?.host || "").trim() || "(未填主机)";
  const port = Number(config?.port || defaultPortOf(engine));
  return `${host}:${port}`;
}
