/**
 * 仓库守卫测试：把 README 里几条"可被机器验证的声明"钉成断言，防止文档与实现漂移。
 * - 只读仓库文件与 git 元数据，不引入任何新依赖；
 * - 配置类声明一律用文本解析，不依赖 Nuxt 运行时（node --test 下没有 defineNuxtConfig）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { DbConfig, SyncJob, TableInfo } from "../../shared/types/db.ts";
import { defaultPortOf, normalizeDbConfig } from "../../shared/utils/endpoint.ts";
import type { CopyTableParams, DbAdapter } from "./adapters/types.ts";
import { createJobRunner } from "./job-runner.ts";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relativePath), "utf8");
}

/**
 * 去掉注释后再匹配，避免把注释里的示例数字当成真实配置。
 * `//` 前一个字符若是 `:` 或引号则保留，兼容字符串里的 "http://"。
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

/** 读取 git 跟踪文件列表；环境里没有 git 或不在工作树内时返回 null。 */
function gitTrackedFiles(): string[] | null {
  try {
    const out = execFileSync("git", ["ls-files", "-z"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 32 * 1024 * 1024,
    });
    return out.split("\0").filter((entry) => entry.length > 0);
  } catch {
    return null;
  }
}

test("README「服务监听 0.0.0.0:3001」与 nuxt.config.ts 的 devServer 一致", () => {
  const config = stripComments(readRepoFile("nuxt.config.ts"));
  const block = /devServer\s*:\s*\{([\s\S]*?)\}/.exec(config);
  assert.ok(block, "nuxt.config.ts 里应存在 devServer 配置块");
  const body = block ? block[1] ?? "" : "";

  const host = /host\s*:\s*["'`]([^"'`]*)["'`]/.exec(body);
  assert.ok(host, "devServer 必须显式写 host（只写 port 时 Vite 默认绑 localhost）");
  assert.equal(host?.[1], "0.0.0.0");

  const port = /port\s*:\s*(\d+)/.exec(body);
  assert.ok(port, "devServer 必须显式写 port");
  assert.equal(Number(port?.[1]), 3001);
});

test("README「data/ 已加入 .gitignore」：.gitignore 里存在忽略规则", () => {
  const rules = readRepoFile(".gitignore")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));

  assert.ok(
    rules.some((rule) => rule === "/data/" || rule === "data/"),
    `.gitignore 应包含忽略 data/ 目录的规则，实际规则：${rules.join(" | ")}`
  );
});

test("README「账号密码文件不会进入仓库」：git 没有跟踪 data/ 下的任何文件", (t) => {
  const tracked = gitTrackedFiles();
  if (!tracked) {
    t.skip("当前环境无法执行 git（例如源码包导出），跳过 git ls-files 校验");
    return;
  }

  const leaked = tracked
    .map((file) => file.replace(/\\/g, "/"))
    .filter(
      (file) =>
        file === "data" ||
        file.startsWith("data/") ||
        path.posix.basename(file) === "db-accounts.json"
    );
  assert.deepEqual(leaked, [], "data/ 下的账号密码文件不应被 git 跟踪");
});

test("README「MySQL 默认端口 3306，ClickHouse 默认端口 8123」与代码默认值一致", () => {
  // 单一真源：shared/utils/endpoint.ts 的 defaultPortOf
  assert.equal(defaultPortOf("mysql"), 3306);
  assert.equal(defaultPortOf("clickhouse"), 8123);

  // 连库与任务启动都走 normalizeDbConfig 补默认端口，实际生效值必须与 README 一致
  assert.equal(normalizeDbConfig({ engine: "mysql", host: "10.0.0.1" }).port, 3306);
  assert.equal(normalizeDbConfig({ engine: "clickhouse", host: "10.0.0.1" }).port, 8123);

  // 显式填写的端口不能被默认值覆盖
  assert.equal(normalizeDbConfig({ engine: "mysql", host: "10.0.0.1", port: 3307 }).port, 3307);
  assert.equal(normalizeDbConfig({ engine: "clickhouse", host: "10.0.0.1", port: 8443 }).port, 8443);
});

const SRC: DbConfig = { engine: "mysql", host: "10.0.0.1", port: 3306, username: "root", password: "s" };
const TGT: DbConfig = { engine: "mysql", host: "10.0.0.2", port: 3306, username: "root", password: "t" };

async function waitForTerminal(getJob: (id: string) => SyncJob | null, id: string): Promise<SyncJob> {
  for (let i = 0; i < 200; i++) {
    const snap = getJob(id);
    if (snap && !["running", "paused"].includes(snap.status)) return snap;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`等待任务 ${id} 结束超时`);
}

test("README「同一时间只跑一个任务」：运行中再启动不会并发执行，结束后才放行", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let firstEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    firstEntered = resolve;
  });

  let holdFirstCopy = true;
  let copies = 0;
  let inFlight = 0;
  let maxInFlight = 0;

  const adapter: DbAdapter = {
    engine: "mysql",
    async testConnection() {},
    invalidate() {},
    async listDatabases() {
      return ["app_db"];
    },
    async listTables(): Promise<TableInfo[]> {
      return [{ tableName: "users", rowCount: 10 }];
    },
    async ensureDatabase() {},
    async copyTable({ databaseName, tableName }: CopyTableParams) {
      copies += 1;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      if (holdFirstCopy) {
        firstEntered();
        await gate;
      }
      inFlight -= 1;
      return {
        databaseName,
        tableName,
        success: true,
        outcome: "success",
        rowsCopied: 1,
        timeMs: 1,
        message: "克隆成功",
      };
    },
  };

  const runner = createJobRunner(() => adapter);
  const payload = {
    sourceConfig: SRC,
    targetConfig: TGT,
    dbTableMap: { app_db: ["users"] },
    parallelism: 1,
  };

  const first = runner.startSync(payload);
  await entered;
  assert.equal(runner.getActiveJob().activeJob?.id, first.jobId);

  // 第一个任务仍卡在 copyTable 里。此时再启动一个任务：无论实现是"直接拒绝"还是"排队等待"，
  // 都不允许出现第二个并发执行的克隆（断言的是并发度，而不是具体报错文案）。
  let queuedJobId: string | null = null;
  try {
    queuedJobId = runner.startSync(payload).jobId;
  } catch {
    queuedJobId = null;
  }
  assert.equal(runner.getActiveJob().activeJob?.id, first.jobId, "运行中不应出现第二个活动任务");
  assert.equal(copies, 1, "运行中不应开始第二个克隆");

  holdFirstCopy = false;
  release();
  const firstSnap = await waitForTerminal(runner.getJob, first.jobId);
  assert.equal(firstSnap.status, "success");
  assert.equal(runner.getActiveJob().activeJob, null);

  // 任务结束后锁必须释放：刚才被拒绝的话现在能正常启动，被排队的话在这里跑完。
  const secondId = queuedJobId ?? runner.startSync(payload).jobId;
  const secondSnap = await waitForTerminal(runner.getJob, secondId);
  assert.equal(secondSnap.status, "success");
  assert.equal(copies, 2);
  assert.equal(maxInFlight, 1, "同一时间只应有一个克隆任务在执行");
});
