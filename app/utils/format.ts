/**
 * 前端展示格式化与环境标签常量（端点规则统一从 #shared/utils/endpoint 引入）。
 */
import type { AccountEnv, DbEngine } from "#shared/types/db";

/** 大表提示阈值：当前后端整表读入内存后再分批插入，超过 10 万行给出风险预警（UX-12）。 */
export const LARGE_TABLE_ROWS = 100_000;

export function engineLabel(engine: DbEngine): string {
  return engine === "clickhouse" ? "ClickHouse" : "MySQL";
}

export function formatNumber(value: number): string {
  return Number(value || 0).toLocaleString("en-US");
}

export function formatRowsCompact(value: number): string {
  const n = Number(value || 0);
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(2)} 亿行`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(n >= 1_000_000 ? 0 : 1)} 万行`;
  return `${n.toLocaleString("en-US")} 行`;
}

export function formatDuration(ms: number): string {
  if (!ms || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(sec < 10 ? 2 : 1)} 秒`;
  const minutes = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return rem === 0 ? `${minutes} 分` : `${minutes} 分 ${rem} 秒`;
}

export const ENV_META: Record<
  AccountEnv,
  { label: string; color: "neutral" | "info" | "warning" | "error"; desc: string }
> = {
  local: { label: "本地", color: "neutral", desc: "本机开发环境" },
  test: { label: "测试", color: "info", desc: "团队测试环境" },
  staging: { label: "预发", color: "warning", desc: "预发布 / 灰度环境" },
  prod: { label: "生产", color: "error", desc: "生产环境（设为目标将触发强二次确认）" },
};

export function extractErrorMessage(err: unknown, fallback = "请求失败，请检查本地服务是否运行"): string {
  if (!err) return fallback;
  const e = err as { data?: { message?: string }; statusMessage?: string; message?: string };
  return e.data?.message || e.message || e.statusMessage || fallback;
}
