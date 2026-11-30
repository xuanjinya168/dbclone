<template>
  <UCard>
    <template #header>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-2">
          <strong class="text-highlighted">
            {{ job.syncMode === "structure" ? "表结构重建进度" : "覆盖克隆进度" }}
          </strong>
          <UBadge :color="statusBadge.color" variant="subtle" size="sm">
            {{ statusBadge.label }}
          </UBadge>
          <span
            v-if="job.sourceLabel && job.targetLabel"
            class="text-xs font-mono text-muted flex items-center gap-1"
          >
            <span>{{ job.sourceLabel }}</span>
            <UIcon name="i-lucide-arrow-right" class="size-3.5" />
            <span class="text-highlighted">{{ job.targetLabel }}</span>
          </span>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <template v-if="job.stopRequested && syncing">
            <UButton color="warning" variant="soft" loading disabled size="sm">
              等待本批提交后停止…
            </UButton>
          </template>
          <template v-else-if="job.status === 'running'">
            <UButton
              color="warning"
              variant="soft"
              icon="i-lucide-pause"
              size="sm"
              :loading="controlling"
              @click="$emit('pause')"
            >
              暂停
            </UButton>
            <UButton
              color="error"
              icon="i-lucide-square"
              size="sm"
              :loading="controlling"
              @click="$emit('stop')"
            >
              停止
            </UButton>
          </template>
          <template v-else-if="job.status === 'paused'">
            <UButton
              color="primary"
              icon="i-lucide-play"
              size="sm"
              :loading="controlling"
              @click="$emit('resume')"
            >
              继续
            </UButton>
            <UButton
              color="error"
              icon="i-lucide-square"
              size="sm"
              :loading="controlling"
              @click="$emit('stop')"
            >
              停止
            </UButton>
          </template>
          <template v-else>
            <UButton
              v-if="retryableCount > 0"
              color="primary"
              icon="i-lucide-rotate-cw"
              size="sm"
              @click="$emit('retry-failed')"
            >
              重试未成功表 ({{ retryableCount }})
            </UButton>
            <UButton
              color="neutral"
              variant="outline"
              icon="i-lucide-sliders-horizontal"
              size="sm"
              @click="$emit('back-to-select')"
            >
              返回调整选表
            </UButton>
          </template>
        </div>
      </div>
    </template>

    <UAlert
      v-if="pollError"
      color="warning"
      variant="subtle"
      icon="i-lucide-wifi-off"
      title="与本地服务轮询连接异常"
      :description="pollError"
      class="mb-4"
    />

    <!-- KPI 汇总条（UX-11 & UX-18） -->
    <div class="grid grid-cols-2 sm:grid-cols-5 gap-2.5 mb-4">
      <div class="rounded-lg border border-default bg-muted/40 px-3 py-2">
        <div class="text-[11px] text-muted">已完成 / 总表数</div>
        <div class="text-base font-semibold font-mono tabular-nums text-highlighted mt-0.5">
          {{ job.finishedTables }} / {{ job.totalTables }}
        </div>
      </div>
      <div class="rounded-lg border border-default bg-muted/40 px-3 py-2">
        <div class="text-[11px] text-muted">成功</div>
        <div class="text-base font-semibold font-mono tabular-nums text-success mt-0.5">
          {{ counts.succeeded }}
        </div>
      </div>
      <div class="rounded-lg border border-default bg-muted/40 px-3 py-2">
        <div class="text-[11px] text-muted">失败</div>
        <div
          class="text-base font-semibold font-mono tabular-nums mt-0.5"
          :class="counts.failed > 0 ? 'text-error' : 'text-muted'"
        >
          {{ counts.failed }}
        </div>
      </div>
      <div class="rounded-lg border border-default bg-muted/40 px-3 py-2">
        <div class="text-[11px] text-muted">已取消</div>
        <div class="text-base font-semibold font-mono tabular-nums text-muted mt-0.5">
          {{ counts.canceled }}
        </div>
      </div>
      <div class="rounded-lg border border-default bg-muted/40 px-3 py-2">
        <div class="text-[11px] text-muted">已拷贝 / 耗时</div>
        <div class="text-xs font-semibold font-mono tabular-nums text-highlighted mt-1 truncate">
          {{ formatNumber(counts.totalRowsCopied) }} 行 · {{ formatDuration(job.elapsedMs || 0) }}
        </div>
      </div>
    </div>

    <div class="flex flex-wrap items-center justify-between gap-2 mb-2 text-sm">
      <div class="text-default min-w-0 truncate" :title="job.message">{{ job.message }}</div>
      <div class="text-xs font-mono tabular-nums text-muted shrink-0">{{ percent }}%</div>
    </div>

    <UProgress :model-value="percent" :color="progressColor" size="lg" />

    <!-- 结果状态筛选胶囊（UX-11） -->
    <div class="flex flex-wrap items-center justify-between gap-2 mt-4 mb-2">
      <div class="flex flex-wrap items-center gap-1.5">
        <UButton
          v-for="tab in filterTabs"
          :key="tab.value"
          size="xs"
          :color="rowFilter === tab.value ? 'info' : 'neutral'"
          :variant="rowFilter === tab.value ? 'soft' : 'outline'"
          @click="rowFilter = tab.value"
        >
          {{ tab.label }} ({{ tab.count }})
        </UButton>
      </div>
      <span class="text-xs text-muted">运行中与失败表自动置顶显示</span>
    </div>

    <UTable :data="filteredRows" :columns="jobColumns" class="mt-1">
      <template #databaseName-cell="{ row }">
        <span class="font-mono text-xs">{{ row.original.databaseName }}</span>
      </template>
      <template #tableName-cell="{ row }">
        <span class="font-mono text-xs font-medium text-highlighted">{{ row.original.tableName }}</span>
      </template>
      <template #status-cell="{ row }">
        <UBadge :color="row.original.statusColor" variant="subtle" size="sm">
          {{ row.original.status }}
        </UBadge>
      </template>
      <template #rowsLabel-cell="{ row }">
        <span class="font-mono text-xs tabular-nums">{{ row.original.rowsLabel }}</span>
      </template>
      <template #time-cell="{ row }">
        <span class="font-mono text-xs tabular-nums text-muted">{{ row.original.time }}</span>
      </template>
      <template #message-cell="{ row }">
        <span
          class="text-xs"
          :class="row.original.category === 'failed' ? 'text-error font-medium' : 'text-muted'"
        >
          {{ row.original.message }}
        </span>
      </template>
    </UTable>
  </UCard>
</template>

<script setup lang="ts">
/**
 * 执行监控与恢复面板（UX-02 / UX-11 / UX-15 / UX-18）：
 * - 严格按 Norman 语义色展示状态；
 * - 置顶展示进行中与失败表，并支持按状态筛选；
 * - 结束后如存在失败/取消表，提供「一键重试未成功表」。
 */
import type { JobRow, JobRowFilter, SyncJob } from "~/types/db";
import { jobColumns } from "~/composables/useSyncJob";
import { formatDuration, formatNumber } from "~/utils/format";

const props = defineProps<{
  job: SyncJob;
  syncing: boolean;
  controlling: boolean;
  pollError: string;
  percent: number;
  progressColor: "info" | "warning" | "success" | "error" | "neutral";
  counts: {
    total: number;
    active: number;
    succeeded: number;
    failed: number;
    canceled: number;
    totalRowsCopied: number;
  };
  rows: JobRow[];
  retryableCount: number;
}>();

defineEmits<{
  pause: [];
  resume: [];
  stop: [];
  "retry-failed": [];
  "back-to-select": [];
}>();

const rowFilter = ref<JobRowFilter>("all");

const statusBadge = computed<{
  label: string;
  color: "info" | "warning" | "success" | "error" | "neutral";
}>(() => {
  if (props.job.stopRequested && props.syncing) {
    return { label: "正在停止", color: "warning" };
  }
  switch (props.job.status) {
    case "running":
      return { label: "克隆中", color: "info" };
    case "paused":
      return { label: "已暂停", color: "warning" };
    case "success":
      return { label: "全部成功", color: "success" };
    case "partial_failed":
      return { label: "部分失败", color: "warning" };
    case "failed":
      return { label: "全部失败", color: "error" };
    case "stopped":
      return { label: "已停止", color: "neutral" };
    default:
      return { label: props.job.status, color: "neutral" };
  }
});

const filterTabs = computed(() => [
  { value: "all" as const, label: "全部", count: props.rows.length },
  { value: "active" as const, label: "进行中/排队", count: props.rows.filter((r) => r.category === "active").length },
  { value: "failed" as const, label: "失败", count: props.rows.filter((r) => r.category === "failed").length },
  { value: "success" as const, label: "成功", count: props.rows.filter((r) => r.category === "success").length },
  { value: "canceled" as const, label: "已取消", count: props.rows.filter((r) => r.category === "canceled").length },
]);

const filteredRows = computed(() => {
  if (rowFilter.value === "all") return props.rows;
  return props.rows.filter((row) => row.category === rowFilter.value);
});

// 当任务进入部分失败或全失败终态时，自动重置筛选到全部（失败已在最顶部置顶）
watch(
  () => props.job.id,
  () => {
    rowFilter.value = "all";
  }
);
</script>
