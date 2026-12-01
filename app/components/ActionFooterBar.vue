<template>
  <footer class="fixed inset-x-0 bottom-0 z-20 border-t border-default bg-elevated/95 backdrop-blur shadow-lg">
    <div class="max-w-[90rem] mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
      <div class="min-w-0 space-y-0.5">
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <span class="font-mono text-default">{{ sourceLabel }}</span>
          <UIcon name="i-lucide-arrow-right" class="size-3.5 text-error" />
          <span class="font-mono font-semibold text-highlighted">{{ targetLabel }}</span>
          <span class="text-dimmed">·</span>
          <span class="tabular-nums text-default font-medium">
            已选 {{ selectedDbCount }} 库 {{ selectedTableCount }} 张表
          </span>
          <span v-if="selectedEstimatedRows > 0 && cloneMode === 'full'" class="text-muted tabular-nums">
            (约 {{ formatRowsCompact(selectedEstimatedRows) }})
          </span>
        </div>
        <div v-if="actionBlocker" class="text-xs text-warning flex items-center gap-1">
          <UIcon name="i-lucide-info" class="size-3.5 shrink-0" />
          <span>{{ actionBlocker }}</span>
        </div>
        <div v-else class="text-xs text-muted">
          点击右侧按钮会先执行目标库预检，列出将覆盖的已有表后再由您确认执行。
        </div>
      </div>

      <div v-if="syncing" class="flex items-center gap-2">
        <UBadge color="info" variant="subtle" size="sm" class="tabular-nums">
          任务运行中 · {{ percent }}%
        </UBadge>
        <UButton color="info" variant="soft" size="sm" @click="$emit('jump-monitor')">
          查看执行监控
        </UButton>
      </div>

      <div v-else class="flex flex-wrap items-center gap-2">
        <div class="inline-flex items-center rounded-lg border border-default bg-muted p-0.5">
          <button
            type="button"
            class="px-2.5 py-1 rounded-md text-xs font-medium transition-colors"
            :class="cloneMode === 'full' ? 'bg-elevated text-highlighted shadow-xs' : 'text-muted hover:text-default'"
            @click="$emit('update:cloneMode', 'full')"
          >
            结构 + 数据
          </button>
          <button
            type="button"
            class="px-2.5 py-1 rounded-md text-xs font-medium transition-colors"
            :class="cloneMode === 'structure' ? 'bg-elevated text-highlighted shadow-xs' : 'text-muted hover:text-default'"
            @click="$emit('update:cloneMode', 'structure')"
          >
            仅结构（清空数据）
          </button>
        </div>

        <div class="flex items-center gap-1.5">
          <span class="text-xs text-muted">并行</span>
          <USelect
            :model-value="parallelism"
            :items="parallelItems"
            value-key="value"
            size="sm"
            class="w-24"
            @update:model-value="$emit('update:parallelism', Number($event))"
          />
        </div>

        <div v-if="cloneMode === 'full'" class="flex items-center gap-1.5">
          <span class="text-xs text-muted">每批</span>
          <USelect
            :model-value="batchSize"
            :items="batchItems"
            value-key="value"
            size="sm"
            class="w-28"
            @update:model-value="$emit('update:batchSize', Number($event))"
          />
        </div>

        <UButton
          color="error"
          icon="i-lucide-flame"
          :disabled="Boolean(actionBlocker)"
          @click="$emit('execute')"
        >
          {{ cloneMode === "structure" ? "预检并重建表结构" : "预检并覆盖克隆" }}
        </UButton>
      </div>
    </div>
  </footer>
</template>

<script setup lang="ts">
/**
 * 吸底执行行动栏：将克隆模式、性能参数与破坏性执行动作从选表工具栏中解耦。
 */
import type { CloneMode } from "~/types/db";
import { formatRowsCompact } from "~/utils/format";

defineProps<{
  sourceLabel: string;
  targetLabel: string;
  selectedDbCount: number;
  selectedTableCount: number;
  selectedEstimatedRows: number;
  actionBlocker: string;
  syncing: boolean;
  percent: number;
  cloneMode: CloneMode;
  parallelism: number;
  batchSize: number;
}>();

defineEmits<{
  "update:cloneMode": [value: CloneMode];
  "update:parallelism": [value: number];
  "update:batchSize": [value: number];
  execute: [];
  "jump-monitor": [];
}>();

const parallelItems = [
  { label: "1 张表", value: 1 },
  { label: "2 张表", value: 2 },
  { label: "4 张表", value: 4 },
  { label: "8 张表", value: 8 },
];

const batchItems = [
  { label: "500 行", value: 500 },
  { label: "1,000 行", value: 1000 },
  { label: "2,000 行", value: 2000 },
  { label: "5,000 行", value: 5000 },
];
</script>
