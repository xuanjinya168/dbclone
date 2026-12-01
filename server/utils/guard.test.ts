import test from "node:test";
import assert from "node:assert/strict";
import { isSameEndpoint, normalizeHost } from "../../shared/utils/endpoint.ts";
import {
  computeJobTerminalStatus,
  formatConnError,
  quoteIdent,
  serializeMysqlCell,
  summarizeJobProgress,
} from "./guard.ts";

test("normalizeHost collapses loopback aliases and brackets", () => {
  assert.equal(normalizeHost("localhost"), "<loopback>");
  assert.equal(normalizeHost(" 127.0.0.1 "), "<loopback>");
  assert.equal(normalizeHost("[::1]"), "<loopback>");
  assert.equal(normalizeHost("0.0.0.0"), "<loopback>");
  assert.equal(normalizeHost("DB-Prod.Internal"), "db-prod.internal");
});

test("isSameEndpoint blocks self-cloning across loopback aliases and default ports", () => {
  assert.equal(
    isSameEndpoint(
      { engine: "mysql", host: "localhost", port: 3306 },
      { engine: "mysql", host: "127.0.0.1", port: 3306 }
    ),
    true
  );
  assert.equal(
    isSameEndpoint(
      { engine: "clickhouse", host: "10.0.0.8", port: 8123 },
      { engine: "clickhouse", host: "10.0.0.8" }
    ),
    true
  );
  assert.equal(
    isSameEndpoint(
      { engine: "mysql", host: "127.0.0.1", port: 3306 },
      { engine: "mysql", host: "127.0.0.1", port: 3307 }
    ),
    false
  );
  assert.equal(
    isSameEndpoint(
      { engine: "mysql", host: "127.0.0.1", port: 3306 },
      { engine: "clickhouse", host: "127.0.0.1", port: 3306 }
    ),
    false
  );
});

test("formatConnError classifies actionable database failure causes", () => {
  assert.match(formatConnError({ code: "ER_ACCESS_DENIED_ERROR", message: "Access denied" }, "10.0.0.1", 3306), /认证失败/);
  assert.match(formatConnError({ code: "ECONNREFUSED", message: "connect ECONNREFUSED" }, "10.0.0.1", 3306), /连接被拒绝/);
  assert.match(formatConnError({ code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND" }, "bad.host", 3306), /主机名无法解析/);
  assert.match(formatConnError({ code: "ETIMEDOUT", message: "timeout" }, "10.0.0.1", 3306), /连接超时/);
});

test("computeJobTerminalStatus never reports success when tables failed", () => {
  assert.equal(
    computeJobTerminalStatus(false, [
      { success: false, outcome: "failed", rowsCopied: 0 },
      { success: false, outcome: "failed", rowsCopied: 0 },
    ]),
    "failed"
  );
  assert.equal(
    computeJobTerminalStatus(false, [
      { success: true, outcome: "success", rowsCopied: 10 },
      { success: false, outcome: "failed", rowsCopied: 0 },
    ]),
    "partial_failed"
  );
  assert.equal(
    computeJobTerminalStatus(false, [{ success: true, outcome: "success", rowsCopied: 10 }]),
    "success"
  );
  assert.equal(
    computeJobTerminalStatus(true, [{ success: true, outcome: "success", rowsCopied: 10 }]),
    "stopped"
  );
});

test("summarizeJobProgress excludes canceled tables from completed count and adds running fraction", () => {
  const stopped = summarizeJobProgress(
    10,
    [
      { success: true, outcome: "success", rowsCopied: 100 },
      { success: false, outcome: "canceled", rowsCopied: 0 },
      { success: false, outcome: "canceled", rowsCopied: 0 },
    ],
    []
  );
  assert.equal(stopped.completedTables, 1);
  assert.equal(stopped.succeededTables, 1);
  assert.equal(stopped.canceledTables, 2);
  assert.equal(stopped.percent, 10);

  const running = summarizeJobProgress(1, [], [{ rowsCopied: 5000, estimatedRows: 10000 }]);
  assert.equal(running.completedTables, 0);
  assert.equal(running.totalRowsCopied, 5000);
  assert.equal(running.percent, 50);
});

test("quoteIdent escapes embedded backticks safely", () => {
  assert.equal(quoteIdent("orders"), "`orders`");
  assert.equal(quoteIdent("weird`table"), "`weird``table`");
});

test("serializeMysqlCell stringifies JSON objects/arrays while preserving binary, Date, and primitives", () => {
  assert.equal(serializeMysqlCell({ a: 1, b: [2, 3] }), '{"a":1,"b":[2,3]}');
  assert.equal(serializeMysqlCell(["x", "y"]), '["x","y"]');
  const buf = Buffer.from([1, 2, 3]);
  assert.equal(serializeMysqlCell(buf), buf);
  const dt = new Date("2026-01-01T00:00:00Z");
  assert.equal(serializeMysqlCell(dt), dt);
  assert.equal(serializeMysqlCell(null), null);
  assert.equal(serializeMysqlCell("2026-01-01 12:00:00"), "2026-01-01 12:00:00");
  assert.equal(serializeMysqlCell(42), 42);
});
