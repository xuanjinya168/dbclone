/**
 * 服务端与单测共用的纯逻辑：端点归一化防呆、连接错误归类、任务终态与进度汇总。
 * 不依赖数据库连接或 Nitro 运行时，可直接用 node --test 跑单测。
 */

export type Engine = "mysql" | "clickhouse";
export type AccountEnv = "local" | "test" | "staging" | "prod";
export type TableOutcome = "success" | "failed" | "canceled";
export type JobTerminalStatus = "success" | "partial_failed" | "failed" | "stopped";

export type EndpointLike = {
  engine?: string;
  host?: string;
  port?: number | string;
};

export type ResultLike = {
  outcome?: TableOutcome;
  success: boolean;
  rowsCopied: number;
};

export type RunningLike = {
  rowsCopied: number;
  estimatedRows?: number;
};

export function normalizeEngine(engine?: string): Engine {
  return engine === "clickhouse" ? "clickhouse" : "mysql";
}

export function defaultPortOf(engine: Engine): number {
  return engine === "clickhouse" ? 8123 : 3306;
}

/** 安全转义 MySQL / ClickHouse 反引号标识符，避免库表/列名含反引号时破坏 SQL。 */
export function quoteIdent(name: string): string {
  return "`" + String(name).replace(/`/g, "``") + "`";
}

/**
 * 规整 mysql2 查出的单元格值，避免插入时报错：
 * - mysql2 会把 JSON 列自动反序列化为 JS 对象/数组，直接传给 VALUES (?) 会被转成 `k`='v' 导致语法错；
 * - Buffer / Uint8Array / Date / 原始类型原样保留。
 */
export function serializeMysqlCell(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return value;
  if (Buffer.isBuffer(value) || value instanceof Uint8Array || value instanceof Date) {
    return value;
  }
  return JSON.stringify(value);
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

/** UX-10：把底层 MySQL / ClickHouse 异常归类为可指导排查的中文原因。 */
export function formatConnError(error: unknown, host: string, port: number): string {
  const err = error as { code?: string; errno?: number; message?: string } | null;
  const code = String(err?.code || "").toUpperCase();
  const raw = String(err?.message || "").trim();
  const lower = raw.toLowerCase();

  if (
    code === "ER_ACCESS_DENIED_ERROR" ||
    code === "ER_DBACCESS_DENIED_ERROR" ||
    lower.includes("access denied") ||
    lower.includes("authentication failed") ||
    lower.includes("wrong password") ||
    lower.includes("401") ||
    lower.includes("403")
  ) {
    return "认证失败：用户名或密码错误，或该账号无权从本机访问";
  }
  if (code === "ECONNREFUSED" || lower.includes("econnrefused")) {
    return `连接被拒绝：${host}:${port} 未监听或被防火墙拦截`;
  }
  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || lower.includes("enotfound")) {
    return `主机名无法解析：请检查「${host}」是否拼写正确`;
  }
  if (code === "ETIMEDOUT" || code === "CONNECT_TIMEOUT" || lower.includes("timeout")) {
    return `连接超时：无法在规定时间内连上 ${host}:${port}，请检查网络或安全组`;
  }
  if (code === "ER_NOT_SUPPORTED_AUTH_MODE" || lower.includes("auth_plugin")) {
    return "认证插件不兼容：目标 MySQL 认证方式不被当前驱动支持";
  }
  if (code === "EHOSTUNREACH" || code === "ENETUNREACH") {
    return `网络不可达：无法路由至 ${host}:${port}`;
  }
  return raw ? `连接失败：${raw}` : "连接失败，请检查主机、端口与账号配置";
}

export function resolveOutcome(row: ResultLike): TableOutcome {
  if (row.outcome) return row.outcome;
  return row.success ? "success" : "failed";
}

/**
 * UX-02：根据真实逐表结果判定任务终态，杜绝“全表失败却报成功”的虚假绿灯。
 */
export function computeJobTerminalStatus(stopRequested: boolean, results: ResultLike[]): JobTerminalStatus {
  if (stopRequested) return "stopped";
  let succeeded = 0;
  let failed = 0;
  for (const row of results) {
    const outcome = resolveOutcome(row);
    if (outcome === "success") succeeded += 1;
    else if (outcome === "failed") failed += 1;
  }
  if (failed === 0) return "success";
  if (succeeded === 0) return "failed";
  return "partial_failed";
}

/**
 * UX-02 & UX-18：准确汇总已完成/成功/失败/取消表数与平滑进度。
 * - 取消的表不计入 completedTables，避免中途停止时进度误跳 100%。
 * - 运行中且已知预估行数时，把当前已复制行数折算为单表内部分进度，避免大表长期卡在 0%。
 */
export function summarizeJobProgress(
  totalTables: number,
  results: ResultLike[],
  running: RunningLike[]
) {
  let succeededTables = 0;
  let failedTables = 0;
  let canceledTables = 0;
  let totalRowsCopied = 0;

  for (const row of results) {
    const outcome = resolveOutcome(row);
    if (outcome === "success") succeededTables += 1;
    else if (outcome === "failed") failedTables += 1;
    else canceledTables += 1;
    totalRowsCopied += Number(row.rowsCopied || 0);
  }

  let runningFraction = 0;
  for (const item of running) {
    const copied = Number(item.rowsCopied || 0);
    totalRowsCopied += copied;
    const est = Number(item.estimatedRows || 0);
    if (est > 0 && copied > 0) {
      runningFraction += Math.min(0.95, copied / est);
    }
  }

  const completedTables = succeededTables + failedTables;
  const percent =
    totalTables > 0
      ? Math.min(100, Math.round(((completedTables + runningFraction) * 100) / totalTables))
      : 0;

  return {
    succeededTables,
    failedTables,
    canceledTables,
    completedTables,
    totalRowsCopied,
    percent,
  };
}
