/**
 * 常用账号本地文件存储（data/db-accounts.json）。
 * 职责单一：只负责账号校验、读写与增删，与数据库连接和任务调度彻底解耦。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import type { AccountEnv, DbAccount } from "../../shared/types/db.ts";
import { defaultPortOf, normalizeEngine } from "../../shared/utils/endpoint.ts";

const DEFAULT_ACCOUNT_FILE = path.resolve(
  fileURLToPath(new URL("../../data/db-accounts.json", import.meta.url))
);

function normalizeEnv(env: unknown): AccountEnv | undefined {
  if (env === "local" || env === "test" || env === "staging" || env === "prod") return env;
  return undefined;
}

export function createAccountStore(filePath = DEFAULT_ACCOUNT_FILE) {
  function readAll(): DbAccount[] {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as DbAccount[]) : [];
  }

  function writeAll(accounts: DbAccount[]) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(accounts, null, 2), "utf8");
  }

  function list(): DbAccount[] {
    return readAll();
  }

  function save(input: Record<string, unknown>): DbAccount {
    if (!input || !String(input.name || "").trim()) {
      throw new Error("请填写账号名称");
    }
    if (!String(input.host || "").trim()) {
      throw new Error("请填写主机地址");
    }
    if (!String(input.username || "").trim()) {
      throw new Error("请填写用户名");
    }
    const accounts = readAll();
    const engine = normalizeEngine(typeof input.engine === "string" ? input.engine : undefined);
    const env = normalizeEnv(input.env);
    const item: DbAccount = {
      id: input.id ? String(input.id) : crypto.randomUUID(),
      name: String(input.name).trim(),
      engine,
      host: String(input.host).trim(),
      port: Number(input.port || defaultPortOf(engine)),
      username: String(input.username).trim(),
      password: input.password == null ? "" : String(input.password),
      ...(env ? { env } : {}),
    };
    const index = accounts.findIndex((a) => a.id === item.id);
    if (index >= 0) {
      accounts[index] = item;
    } else {
      accounts.push(item);
    }
    writeAll(accounts);
    return item;
  }

  function remove(id: string): boolean {
    const accounts = readAll();
    const next = accounts.filter((a) => a.id !== id);
    if (next.length === accounts.length) return false;
    writeAll(next);
    return true;
  }

  return { list, save, remove };
}
