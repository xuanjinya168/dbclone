import type { TableColumn } from "@nuxt/ui";
import type { SyncJob, JobRow, ToastColor } from "~/types/db";

const TERMINAL = new Set(["success", "failed", "stopped"]);

export const jobColumns: TableColumn<JobRow>[] = [
  { accessorKey: "databaseName", header: "数据库" },
  { accessorKey: "tableName", header: "表名" },
  { accessorKey: "status", header: "状态" },
  { accessorKey: "rowsCopied", header: "行数" },
  { accessorKey: "time", header: "耗时" },
  { accessorKey: "message", header: "消息" },
];

export function useSyncJob(notify: (title: string, color?: ToastColor) => void) {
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
    if (!res.success || !res.data || jobId.value !== id || !syncing.value) return;
    job.value = res.data;
    if (!TERMINAL.has(res.data.status)) return;
    syncing.value = false;
    if (res.data.status === "failed") notify(res.data.message || "同步失败");
    else if (res.data.status === "success") notify("同步完成", "success");
  }

  async function control(action: "pause" | "resume" | "stop") {
    if (!jobId.value) return false;
    const res = await $fetch<{ success: boolean; message?: string; data?: SyncJob }>(
      `/api/sync/${encodeURIComponent(jobId.value)}/${action}`,
      { method: "POST" }
    );
    if (!res.success || !res.data) {
      notify(res.message || "操作失败");
      return false;
    }
    job.value = res.data;
    return true;
  }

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
