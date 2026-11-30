import type { TableColumn } from "@nuxt/ui";
import type { JobRow, SyncJob, ToastColor } from "~/types/db";
import { extractErrorMessage, formatDuration, formatNumber } from "~/utils/format";

/** 这四种状态表示任务已经结束，应该停掉轮询（含部分失败 partial_failed） */
const TERMINAL = new Set(["success", "partial_failed", "failed", "stopped"]);

export const jobColumns: TableColumn<JobRow>[] = [
  { accessorKey: "databaseName", header: "数据库" },
  { accessorKey: "tableName", header: "表名" },
  { accessorKey: "status", header: "状态" },
  { accessorKey: "rowsLabel", header: "已拷贝行数" },
  { accessorKey: "time", header: "耗时" },
  { accessorKey: "message", header: "详情" },
];

/**
 * 克隆任务的前端状态机：启动、轮询进度、断连容错、页面刷新续接、暂停/继续/停止、失败表提取。
 */
export function useSyncJob(onNotify: (title: string, color?: ToastColor, description?: string) => void) {
  const job = ref<SyncJob | null>(null);
  const jobId = ref("");
  const syncing = ref(false);
  const pollError = ref("");
  const controlling = ref(false);
  let timer: ReturnType<typeof setInterval> | null = null;

  const percent = computed(() => {
    if (!job.value) return 0;
    if (typeof job.value.percent === "number") return job.value.percent;
    return job.value.totalTables ? Math.round((job.value.finishedTables * 100) / job.value.totalTables) : 0;
  });

  // Norman 1-to-1 语义色：运行中用 info（石板蓝），成功才用 success（翡翠绿），暂停/部分失败用 warning（琥珀黄），失败用 error（朱红）
  const progressColor = computed<"info" | "warning" | "success" | "error" | "neutral">(() => {
    const status = job.value?.status;
    if (status === "paused" || status === "partial_failed") return "warning";
    if (status === "success") return "success";
    if (status === "failed") return "error";
    if (status === "stopped") return "neutral";
    return "info";
  });

  const summaryCounts = computed(() => {
    const j = job.value;
    if (!j) {
      return {
        total: 0,
        active: 0,
        succeeded: 0,
        failed: 0,
        canceled: 0,
        totalRowsCopied: 0,
      };
    }
    const succeeded =
      typeof j.succeededTables === "number"
        ? j.succeededTables
        : j.results.filter((r) => (r.outcome ? r.outcome === "success" : r.success)).length;
    const canceled =
      typeof j.canceledTables === "number"
        ? j.canceledTables
        : j.results.filter((r) => r.outcome === "canceled").length;
    const failed =
      typeof j.failedTables === "number"
        ? j.failedTables
        : j.results.filter((r) => (r.outcome ? r.outcome === "failed" : !r.success)).length;
    const active = j.runningTables.length + (j.pendingTables?.length || 0);
    const totalRowsCopied =
      typeof j.totalRowsCopied === "number"
        ? j.totalRowsCopied
        : j.results.reduce((s, r) => s + Number(r.rowsCopied || 0), 0) +
          j.runningTables.reduce((s, r) => s + Number(r.rowsCopied || 0), 0);
    return {
      total: j.totalTables,
      active,
      succeeded,
      failed,
      canceled,
      totalRowsCopied,
    };
  });

  /** UX-15：把正在跑的表置顶，紧跟失败表，再是排队中、已成功、已取消，避免正在跑的表被推到屏外。 */
  const jobRows = computed<JobRow[]>(() => {
    const j = job.value;
    if (!j) return [];

    const running: JobRow[] = j.runningTables.map((row) => {
      const isStopping = Boolean(j.stopRequested);
      const isPaused = j.status === "paused";
      const est = Number(row.estimatedRows || 0);
      const rowsLabel =
        j.syncMode === "structure"
          ? "—"
          : est > 0
            ? `${formatNumber(row.rowsCopied)} / ~${formatNumber(est)}`
            : formatNumber(row.rowsCopied);
      return {
        key: `run-${row.databaseName}.${row.tableName}`,
        databaseName: row.databaseName,
        tableName: row.tableName,
        category: "active",
        status: isStopping ? "等待停止…" : isPaused ? "已暂停" : "克隆中…",
        statusColor: isStopping || isPaused ? "warning" : "info",
        rowsCopied: row.rowsCopied,
        rowsLabel,
        time: row.startedAt ? formatDuration(Date.now() - row.startedAt) : "—",
        message: isStopping
          ? "等待当前批次写入完成后中断"
          : isPaused
            ? "已暂停，等待继续"
            : j.syncMode === "structure"
              ? "重建表结构中"
              : "分批写入中",
      };
    });

    const failed: JobRow[] = [];
    const succeeded: JobRow[] = [];
    const canceled: JobRow[] = [];

    for (const row of j.results) {
      const outcome = row.outcome || (row.success ? "success" : "failed");
      const base: JobRow = {
        key: `res-${row.databaseName}.${row.tableName}`,
        databaseName: row.databaseName,
        tableName: row.tableName,
        category: outcome,
        status: outcome === "success" ? "成功" : outcome === "canceled" ? "已取消" : "失败",
        statusColor: outcome === "success" ? "success" : outcome === "canceled" ? "neutral" : "error",
        rowsCopied: row.rowsCopied,
        rowsLabel: j.syncMode === "structure" && outcome === "success" ? "0（仅结构）" : formatNumber(row.rowsCopied),
        time: formatDuration(row.timeMs),
        message: row.message,
      };
      if (outcome === "failed") failed.push(base);
      else if (outcome === "canceled") canceled.push(base);
      else succeeded.push(base);
    }

    const pending: JobRow[] = (j.pendingTables || []).map((row) => ({
      key: `pen-${row.databaseName}.${row.tableName}`,
      databaseName: row.databaseName,
      tableName: row.tableName,
      category: "active",
      status: "排队中",
      statusColor: "neutral",
      rowsCopied: 0,
      rowsLabel: row.estimatedRows ? `~${formatNumber(row.estimatedRows)}` : "—",
      time: "—",
      message: "等待空闲 worker",
    }));

    return [...running, ...failed, ...pending, ...succeeded, ...canceled];
  });

  /** UX-11：提取未成功的表（失败 + 取消），用于「一键仅重试未成功表」。 */
  const retryableTableMap = computed<Record<string, string[]>>(() => {
    const j = job.value;
    if (!j || syncing.value) return {};
    const map: Record<string, string[]> = {};
    for (const row of j.results) {
      const outcome = row.outcome || (row.success ? "success" : "failed");
      if (outcome === "success") continue;
      if (!map[row.databaseName]) map[row.databaseName] = [];
      map[row.databaseName]!.push(row.tableName);
    }
    return map;
  });

  const retryableCount = computed(() =>
    Object.values(retryableTableMap.value).reduce((sum, list) => sum + list.length, 0)
  );

  function stopPolling() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  /** 先切断旧轮询，再进入「启动中」，避免旧任务结果盖住新任务 */
  function beginJob(totalTables: number, syncMode: "full" | "structure") {
    stopPolling();
    pollError.value = "";
    jobId.value = "";
    syncing.value = true;
    job.value = {
      id: "",
      status: "running",
      syncMode,
      message: "正在启动克隆任务…",
      totalTables,
      finishedTables: 0,
      succeededTables: 0,
      failedTables: 0,
      canceledTables: 0,
      totalRowsCopied: 0,
      percent: 0,
      elapsedMs: 0,
      runningTables: [],
      pendingTables: [],
      results: [],
    };
  }

  function attachJob(id: string, data?: SyncJob) {
    pollError.value = "";
    jobId.value = id;
    if (data) {
      job.value = data;
      syncing.value = !TERMINAL.has(data.status);
    }
  }

  function failStart(message?: string) {
    stopPolling();
    syncing.value = false;
    if (job.value && !job.value.id) {
      job.value = null;
    }
    if (message) pollError.value = message;
  }

  async function poll() {
    const id = jobId.value;
    if (!id || !syncing.value) return;
    try {
      const res = await $fetch<{ success: boolean; message?: string; data?: SyncJob }>(
        `/api/sync/${encodeURIComponent(id)}`
      );
      if (jobId.value !== id || !syncing.value) return;
      if (!res.success || !res.data) {
        pollError.value = res.message || "任务快照获取失败（服务可能已重启）";
        syncing.value = false;
        return;
      }
      pollError.value = "";
      job.value = res.data;
      if (!TERMINAL.has(res.data.status)) return;
      syncing.value = false;
      if (res.data.status === "failed") {
        onNotify("克隆全部失败", "error", res.data.message);
      } else if (res.data.status === "partial_failed") {
        onNotify("克隆部分失败", "warning", res.data.message);
      } else if (res.data.status === "stopped") {
        onNotify("克隆已停止", "warning", res.data.message);
      } else if (res.data.status === "success") {
        onNotify(res.data.syncMode === "structure" ? "表结构重建完成" : "覆盖克隆完成", "success", res.data.message);
      }
    } catch (err) {
      pollError.value = `进度轮询暂时失联：${extractErrorMessage(err)}，稍后自动重试…`;
    }
  }

  /** UX-06：页面刷新后自动查询服务端活动任务，避免刷新失联且后端被 activeJobId 锁死。 */
  async function restoreActiveJob(): Promise<boolean> {
    try {
      const res = await $fetch<{
        success: boolean;
        data?: { activeJob: SyncJob | null; lastJob: SyncJob | null };
      }>("/api/sync/active");
      const active = res.data?.activeJob;
      if (res.success && active) {
        attachJob(active.id, active);
        onNotify("已自动恢复进行中的克隆任务", "info", active.message);
        return true;
      }
    } catch {
      // 忽略启动探测错误
    }
    return false;
  }

  async function control(action: "pause" | "resume" | "stop") {
    if (!jobId.value || controlling.value) return false;
    controlling.value = true;
    try {
      const res = await $fetch<{ success: boolean; message?: string; data?: SyncJob }>(
        `/api/sync/${encodeURIComponent(jobId.value)}/${action}`,
        { method: "POST" }
      );
      if (!res.success || !res.data) {
        onNotify(res.message || "操作失败", "error");
        return false;
      }
      job.value = res.data;
      return true;
    } catch (err) {
      onNotify("操作失败", "error", extractErrorMessage(err));
      return false;
    } finally {
      controlling.value = false;
    }
  }

  watch([jobId, syncing], () => {
    stopPolling();
    if (jobId.value && syncing.value) {
      poll();
      timer = setInterval(poll, 800);
    }
  });

  // UX-06：运行中关闭/刷新浏览器页签前提示用户
  function onBeforeUnload(e: BeforeUnloadEvent) {
    if (!syncing.value) return;
    e.preventDefault();
    e.returnValue = "";
  }

  onMounted(() => {
    if (import.meta.client) {
      window.addEventListener("beforeunload", onBeforeUnload);
    }
  });

  onUnmounted(() => {
    stopPolling();
    if (import.meta.client) {
      window.removeEventListener("beforeunload", onBeforeUnload);
    }
  });

  return {
    job,
    jobId,
    syncing,
    controlling,
    pollError,
    percent,
    progressColor,
    summaryCounts,
    jobRows,
    retryableTableMap,
    retryableCount,
    beginJob,
    attachJob,
    failStart,
    control,
    restoreActiveJob,
  };
}
