/**
 * 服务端统一门面（Facade）。
 * 只负责装配 adapters + accounts + job-runner 并统一包装响应，不含具体驱动或调度细节。
 *
 * 依赖方向：shared ← guard ← adapters / accounts / job-runner ← core ← server/api/*
 */
import type { DbConfig, TableInfo } from "../../shared/types/db.ts";
import { normalizeDbConfig } from "../../shared/utils/endpoint.ts";
import { createAccountStore } from "./accounts.ts";
import { getAdapter } from "./adapters/index.ts";
import { formatConnError } from "./guard.ts";
import { createJobRunner, type PreflightPayload, type StartSyncPayload } from "./job-runner.ts";

const accountStore = createAccountStore();
const runner = createJobRunner(getAdapter);

function ok<T>(data?: T, extra?: Record<string, unknown>) {
  return Object.assign({ success: true, data }, extra || {});
}

function fail(message: string) {
  return { success: false, message };
}

function wrap<A extends unknown[], R>(fn: (...args: A) => Promise<R> | R) {
  return async (...args: A) => {
    try {
      return await fn(...args);
    } catch (e) {
      return fail(e instanceof Error ? e.message : "操作失败");
    }
  };
}

async function testConnection(rawConfig: Partial<DbConfig>) {
  const config = normalizeDbConfig(rawConfig);
  if (!config.host) return fail("请填写主机地址");
  if (!config.username) return fail("请填写用户名");
  const adapter = getAdapter(config.engine);
  try {
    await adapter.testConnection(config);
    return { success: true, message: "连接成功" };
  } catch (e) {
    adapter.invalidate(config);
    return fail(formatConnError(e, config.host, config.port));
  }
}

async function listDatabases(rawConfig: Partial<DbConfig>) {
  const config = normalizeDbConfig(rawConfig);
  const adapter = getAdapter(config.engine);
  return ok(await adapter.listDatabases(config));
}

async function listTables(rawConfig: Partial<DbConfig>) {
  const config = normalizeDbConfig(rawConfig);
  const adapter = getAdapter(config.engine);
  return ok(await adapter.listTables(config, config.database || ""));
}

async function listTablesMulti(sourceConfig: Partial<DbConfig>, databases: string[]) {
  const config = normalizeDbConfig(sourceConfig);
  const adapter = getAdapter(config.engine);
  const data: Record<string, TableInfo[]> = {};
  for (const dbName of databases || []) {
    data[dbName] = await adapter.listTables(config, dbName);
  }
  return ok(data);
}

export default {
  testConnection: wrap(testConnection),
  listDatabases: wrap(listDatabases),
  listTables: wrap(listTables),
  listTablesMulti: wrap(async (body: { sourceConfig?: Partial<DbConfig>; databases?: string[] }) =>
    listTablesMulti(body?.sourceConfig || {}, body?.databases || [])
  ),
  preflightCheck: wrap(async (body: PreflightPayload) => ok(await runner.preflightCheck(body || {}))),
  listAccounts: wrap(async () => ok(accountStore.list())),
  saveAccount: wrap(async (account: Record<string, unknown>) => ok(accountStore.save(account))),
  deleteAccount: wrap(async (id: string) =>
    accountStore.remove(id) ? { success: true, message: "已删除" } : fail("账号不存在")
  ),
  startSync: wrap(async (payload: StartSyncPayload) => {
    const { jobId, data } = runner.startSync(payload || {});
    return { success: true, jobId, data };
  }),
  getJob: wrap(async (id: string) => {
    const data = runner.getJob(id);
    return data ? ok(data) : fail("克隆任务不存在");
  }),
  getActiveJob: wrap(async () => ok(runner.getActiveJob())),
  pauseJob: wrap(async (id: string) => ok(runner.pauseJob(id))),
  resumeJob: wrap(async (id: string) => ok(runner.resumeJob(id))),
  stopJob: wrap(async (id: string) => ok(runner.stopJob(id))),
};
