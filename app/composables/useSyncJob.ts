import type { TableColumn } from "@nuxt/ui";
import type { SyncJob, JobRow, ToastColor } from "~/types/db";

/** 这三种状态表示任务已经结束，应该停掉轮询 */
const TERMINAL = new Set(["success", "failed", "stopped"]);

export const jobColumns: TableColumn<JobRow>[] = [
  { accessorKey: "databaseName", header: "数据库" },
  { accessorKey: "tableName", header: "表名" },
  { accessorKey: "status", header: "状态" },
  { accessorKey: "rowsCopied", header: "行数" },
  { accessorKey: "time", header: "耗时" },
  { accessorKey: "message", header: "消息" },
];

/**
 * 同步任务的前端状态机：启动、轮询进度、暂停/继续/停止。
 *
 * 注意：第一次同步结束后再点「开始同步」，必须先清空旧 jobId。
 * 否则 watch 会拿着旧任务去轮询，旧任务已是 success，会立刻把 syncing 打回 false，
 * 新任务看起来就像「点了没反应」。
 */
export function useSyncJob(onNotify: (title: string, color?: ToastColor) => void) {
  const job = ref<SyncJob | null>(null);
  const jobId = ref("");
  const syncing = ref(false);
  let timer: ReturnType<typeof setInterval> | null = null;

  const percent = computed(() =>
    job.value?.totalTables ? Math.round((job.value.finishedTables * 100) / job.value.totalTables) : 0
  );

  const progressColor = computed(() => {
    const status = job.value?.status;
    if (status === "paused") return "warning";
    if (status === "success") return "success";
    if (status === "failed") return "error";
    if (status === "stopped") return "neutral";
    return "primary";
  });

  const jobRows = computed<JobRow[]>(() => {
    if (!job.value) return [];
    const done = job.value.results.map((row) => ({
      key: `${row.databaseName}.${row.tableName}`,
      databaseName: row.databaseName,
      tableName: row.tableName,
      status: row.success ? "成功" : "失败",
      statusColor: (row.success ? "success" : "error") as JobRow["statusColor"],
      rowsCopied: row.rowsCopied,
      time: row.timeMs > 0 ? `${row.timeMs}ms` : "-",
      message: row.message,
    }));
    const running = job.value.runningTables.map((row) => ({
      key: `r-${row.databaseName}.${row.tableName}`,
      databaseName: row.databaseName,
      tableName: row.tableName,
      status: "同步中...",
      statusColor: (job.value?.status === "paused" ? "warning" : "info") as JobRow["statusColor"],
      rowsCopied: row.rowsCopied,
      time: "-",
      message: job.value?.status === "paused" ? "已暂停" : "进行中",
    }));
    return [...done, ...running];
  });

  function stopPolling() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  /** 先切断旧轮询，再进入「启动中」，避免旧任务结果盖住新任务 */
  function beginJob(totalTables: number) {
    stopPolling();
    jobId.value = "";
    syncing.value = true;
    job.value = {
      id: "",
      status: "running",
      message: "正在启动同步任务...",
      totalTables,
      finishedTables: 0,
      runningTables: [],
      results: [],
    };
  }

  function attachJob(id: string, data?: SyncJob) {
    jobId.value = id;
    if (data) job.value = data;
  }

  function failStart() {
    syncing.value = false;
  }

  async function poll() {
    const id = jobId.value;
    if (!id || !syncing.value) return;
    const res = await $fetch<{ success: boolean; data?: SyncJob }>(`/api/sync/${encodeURIComponent(id)}`);
    // 请求回来时用户可能已开了新任务，对不上就丢掉这份结果
    if (!res.success || !res.data || jobId.value !== id || !syncing.value) return;
    job.value = res.data;
    if (!TERMINAL.has(res.data.status)) return;
    syncing.value = false;
    if (res.data.status === "failed") onNotify(res.data.message || "同步失败");
    else if (res.data.status === "success") {
      onNotify(res.data.syncMode === "structure" ? "表结构同步完成" : "同步完成", "success");
    }
  }

  async function control(action: "pause" | "resume" | "stop") {
    if (!jobId.value) return false;
    const res = await $fetch<{ success: boolean; message?: string; data?: SyncJob }>(
      `/api/sync/${encodeURIComponent(jobId.value)}/${action}`,
      { method: "POST" }
    );
    if (!res.success || !res.data) {
      onNotify(res.message || "操作失败");
      return false;
    }
    job.value = res.data;
    return true;
  }

  // 有任务 id 且正在同步时，每 800ms 拉一次进度
  watch([jobId, syncing], () => {
    stopPolling();
    if (jobId.value && syncing.value) {
      poll();
      timer = setInterval(poll, 800);
    }
  });
  onUnmounted(stopPolling);

  return {
    job,
    jobId,
    syncing,
    percent,
    progressColor,
    jobRows,
    beginJob,
    attachJob,
    failStart,
    control,
  };
}
