import test from "node:test";
import assert from "node:assert/strict";
import type { DbConfig, SyncJob, TableInfo } from "../../shared/types/db.ts";
import type { CopyTableParams, DbAdapter } from "./adapters/types.ts";
import { createJobRunner } from "./job-runner.ts";

const SRC: DbConfig = { engine: "mysql", host: "10.0.0.1", port: 3306, username: "root", password: "s" };
const TGT: DbConfig = { engine: "mysql", host: "10.0.0.2", port: 3306, username: "root", password: "t" };

function mockAdapter(overrides: Partial<DbAdapter> = {}): DbAdapter {
  return {
    engine: "mysql",
    async testConnection() {},
    invalidate() {},
    async listDatabases() {
      return ["app_db"];
    },
    async listTables(_cfg, dbName): Promise<TableInfo[]> {
      if (dbName === "app_db") return [{ tableName: "users", rowCount: 10 }];
      return [];
    },
    async ensureDatabase() {},
    async copyTable({ databaseName, tableName }: CopyTableParams) {
      return {
        databaseName,
        tableName,
        success: true,
        outcome: "success",
        rowsCopied: 100,
        timeMs: 5,
        message: "克隆成功",
      };
    },
    ...overrides,
  };
}

async function waitForTerminal(getJob: (id: string) => SyncJob | null, id: string): Promise<SyncJob> {
  for (let i = 0; i < 80; i++) {
    const snap = getJob(id);
    if (snap && !["running", "paused"].includes(snap.status)) return snap;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("Timed out waiting for job to finish");
}

test("preflightCheck classifies overwrite vs new tables and blocks same endpoint", async () => {
  const runner = createJobRunner(() => mockAdapter());
  const report = await runner.preflightCheck({
    sourceConfig: SRC,
    targetConfig: TGT,
    dbTableMap: {
      app_db: ["users", "orders"],
      analytics_db: ["events"],
    },
  });

  assert.equal(report.summary.totalDbs, 2);
  assert.deepEqual(report.summary.newDbs, ["analytics_db"]);
  assert.equal(report.summary.overwriteCount, 1);
  assert.equal(report.summary.createCount, 2);

  await assert.rejects(
    () =>
      runner.preflightCheck({
        sourceConfig: { ...SRC, host: "localhost" },
        targetConfig: { ...TGT, host: "127.0.0.1" },
        dbTableMap: { app_db: ["users"] },
      }),
    /同一数据库实例/
  );
});

test("startSync reports partial_failed and failed accurately instead of false success", async () => {
  const runner = createJobRunner(() =>
    mockAdapter({
      async copyTable({ databaseName, tableName }) {
        if (tableName === "bad_table") {
          throw new Error("disk full");
        }
        return {
          databaseName,
          tableName,
          success: true,
          outcome: "success",
          rowsCopied: 42,
          timeMs: 3,
          message: "克隆成功",
        };
      },
    })
  );

  const partial = runner.startSync({
    sourceConfig: SRC,
    targetConfig: TGT,
    dbTableMap: { app_db: ["good_table", "bad_table"] },
  });
  const snap1 = await waitForTerminal(runner.getJob, partial.jobId);
  assert.equal(snap1.status, "partial_failed");
  assert.equal(snap1.succeededTables, 1);
  assert.equal(snap1.failedTables, 1);
  assert.equal(snap1.totalRowsCopied, 42);

  const allFail = runner.startSync({
    sourceConfig: SRC,
    targetConfig: TGT,
    dbTableMap: { app_db: ["bad_table"] },
  });
  const snap2 = await waitForTerminal(runner.getJob, allFail.jobId);
  assert.equal(snap2.status, "failed");
  assert.equal(snap2.succeededTables, 0);
  assert.equal(snap2.failedTables, 1);
});

test("stopJob preserves partial rows, cancels remaining tables, and blocks concurrent start while stopping", async () => {
  let releaseBatch!: () => void;
  const batchGate = new Promise<void>((resolve) => {
    releaseBatch = resolve;
  });
  let inFirstBatch!: () => void;
  const firstBatchEntered = new Promise<void>((resolve) => {
    inFirstBatch = resolve;
  });

  const runner = createJobRunner(() =>
    mockAdapter({
      async copyTable({ databaseName, tableName, hooks }) {
        if (tableName === "t1") {
          hooks.onProgress(500);
          inFirstBatch();
          await batchGate;
          await hooks.checkControl(500);
        }
        return {
          databaseName,
          tableName,
          success: true,
          outcome: "success",
          rowsCopied: 1000,
          timeMs: 10,
          message: "克隆成功",
        };
      },
    })
  );

  const { jobId } = runner.startSync({
    sourceConfig: SRC,
    targetConfig: TGT,
    dbTableMap: { app_db: ["t1", "t2", "t3"] },
    parallelism: 1,
  });

  await firstBatchEntered;
  assert.equal(runner.getActiveJob().activeJob?.id, jobId);

  runner.stopJob(jobId);

  // 正在停止收尾期间，不允许并发启动第二个任务
  assert.throws(
    () =>
      runner.startSync({
        sourceConfig: SRC,
        targetConfig: TGT,
        dbTableMap: { app_db: ["t1"] },
      }),
    /停止收尾中/
  );

  releaseBatch();
  const finalSnap = await waitForTerminal(runner.getJob, jobId);
  assert.equal(finalSnap.status, "stopped");
  assert.equal(finalSnap.succeededTables, 0);
  assert.equal(finalSnap.canceledTables, 3);
  assert.equal(finalSnap.finishedTables, 0);
  assert.equal(finalSnap.percent, 0);
  assert.equal(finalSnap.totalRowsCopied, 500);
  assert.equal(runner.getActiveJob().activeJob, null);
});
