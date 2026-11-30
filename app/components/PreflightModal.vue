<template>
  <UModal
    :open="open"
    :title="mode === 'structure' ? '预检并确认：重建空表结构' : '预检并确认：覆盖克隆结构与数据'"
    description="以下为实时探测目标库后得到的影响面清单，请核对方向和受影响表。"
    :ui="{ content: 'max-w-2xl' }"
    @update:open="$emit('update:open', $event)"
  >
    <template #body>
      <!-- 预检加载态 -->
      <div v-if="loading" class="flex items-center gap-3 py-6 justify-center text-sm text-muted">
        <UIcon name="i-lucide-loader-2" class="size-5 animate-spin text-info" />
        <span>正在连接目标库，检测已有数据库和同名表影响面…</span>
      </div>

      <!-- 预检失败 -->
      <UAlert
        v-else-if="error"
        color="error"
        variant="subtle"
        icon="i-lucide-shield-x"
        title="预检未通过，已阻止执行"
        :description="error"
      />

      <!-- 预检成功：完整方向 + 影响面 -->
      <div v-else-if="report" class="space-y-4">
        <!-- 源 → 目标 方向确认条（UX-08） -->
        <div class="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] items-center gap-2 rounded-lg border border-default bg-muted/40 p-3">
          <div class="min-w-0">
            <div class="flex items-center gap-1.5 text-[11px] text-muted mb-0.5">
              <UBadge color="info" variant="subtle" size="xs">只读源</UBadge>
              <span>{{ engineLabel(report.engine) }}</span>
            </div>
            <div class="font-mono text-sm font-semibold text-highlighted truncate" :title="report.sourceLabel">
              {{ report.sourceLabel }}
            </div>
          </div>
          <div class="flex justify-center">
            <UIcon name="i-lucide-arrow-right" class="size-5 text-error hidden sm:block" />
            <UIcon name="i-lucide-arrow-down" class="size-5 text-error sm:hidden" />
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-1.5 text-[11px] text-muted mb-0.5">
              <UBadge color="error" variant="subtle" size="xs">DROP 覆写目标</UBadge>
              <UBadge v-if="isProdTarget" color="error" variant="solid" size="xs">生产环境</UBadge>
            </div>
            <div class="font-mono text-sm font-semibold text-error truncate" :title="report.targetLabel">
              {{ report.targetLabel }}
            </div>
          </div>
        </div>

        <!-- 模式破坏性说明（UX-07：两个模式都清晰告知 DROP TABLE 后果） -->
        <UAlert
          color="error"
          variant="soft"
          icon="i-lucide-triangle-alert"
          :title="
            mode === 'structure'
              ? '将删除目标同名表并重建为空表（原数据会被永久清空）'
              : `将删除目标同名表并重新写入数据（并行 ${parallelism} 张表，每批 ${batchSize} 行）`
          "
          :description="
            mode === 'structure'
              ? '此模式不会拷贝任何行数据；目标库中已有的同名表会被 DROP TABLE 后按源表结构重建为空表。'
              : '目标库中已有的同名表会被 DROP TABLE 后按源表结构重建并导入数据；中途停止可能导致当前正在写入的表数据不完整。'
          "
        />

        <!-- 实测影响面统计 -->
        <div class="grid grid-cols-3 gap-2.5">
          <div
            class="rounded-lg border px-3 py-2"
            :class="
              report.summary.overwriteCount > 0
                ? 'border-error/50 bg-error/10'
                : 'border-default bg-muted/40'
            "
          >
            <div class="text-[11px] text-muted">将被 DROP 覆盖的已有表</div>
            <div
              class="text-lg font-semibold font-mono tabular-nums mt-0.5"
              :class="report.summary.overwriteCount > 0 ? 'text-error' : 'text-highlighted'"
            >
              {{ report.summary.overwriteCount }} 张
            </div>
          </div>
          <div class="rounded-lg border border-default bg-muted/40 px-3 py-2">
            <div class="text-[11px] text-muted">目标端新建表</div>
            <div class="text-lg font-semibold font-mono tabular-nums text-info mt-0.5">
              {{ report.summary.createCount }} 张
            </div>
          </div>
          <div class="rounded-lg border border-default bg-muted/40 px-3 py-2">
            <div class="text-[11px] text-muted">涉及库 / 自动建库</div>
            <div class="text-lg font-semibold font-mono tabular-nums text-highlighted mt-0.5">
              {{ report.summary.totalDbs }} / {{ report.summary.newDbs.length }}
            </div>
          </div>
        </div>

        <!-- 逐库明细 -->
        <div class="max-h-48 overflow-y-auto rounded-lg border border-default divide-y divide-default text-xs">
          <div v-for="item in report.perDb" :key="item.databaseName" class="p-2.5 space-y-1">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-1.5 font-mono font-semibold text-highlighted">
                <span>{{ item.databaseName }}</span>
                <UBadge v-if="!item.existsOnTarget" color="info" variant="subtle" size="xs">将自动建库</UBadge>
              </div>
              <div class="flex items-center gap-2 tabular-nums">
                <span v-if="item.overwriteTables.length" class="text-error font-medium">
                  覆盖 {{ item.overwriteTables.length }} 张
                </span>
                <span v-if="item.createTables.length" class="text-muted">
                  新建 {{ item.createTables.length }} 张
                </span>
              </div>
            </div>
            <div v-if="item.overwriteTables.length" class="font-mono text-[11px] text-error/90 break-all">
              将被 DROP：{{ item.overwriteTables.slice(0, 8).join("、") }}
              <span v-if="item.overwriteTables.length > 8"> 等 {{ item.overwriteTables.length }} 张</span>
            </div>
          </div>
        </div>

        <!-- 生产目标强二次防呆锁（UX-01 & UX-17） -->
        <div v-if="isProdTarget" class="rounded-lg border border-error bg-error/10 p-3 space-y-2">
          <div class="text-xs font-semibold text-error flex items-center gap-1.5">
            <UIcon name="i-lucide-lock" class="size-4" />
            <span>目标库为「生产环境」，请输入目标主机名 <code class="font-mono px-1 rounded bg-error/15">{{ targetHost }}</code> 以解锁执行</span>
          </div>
          <UInput
            v-model="prodConfirmInput"
            :placeholder="`请输入 ${targetHost}`"
            class="w-full font-mono"
          />
        </div>
      </div>
    </template>

    <template #footer>
      <div class="flex justify-end gap-2 w-full">
        <UButton color="neutral" variant="outline" @click="$emit('update:open', false)">取消</UButton>
        <UButton
          v-if="error"
          color="primary"
          icon="i-lucide-refresh-cw"
          @click="$emit('retry-preflight')"
        >
          重新预检
        </UButton>
        <UButton
          v-else
          color="error"
          icon="i-lucide-flame"
          :disabled="loading || !report || !prodUnlocked"
          @click="$emit('confirm')"
        >
          {{ mode === "structure" ? "确认 DROP 并重建结构" : "确认 DROP 并覆盖克隆" }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>

<script setup lang="ts">
/**
 * 覆盖克隆前的影响面预检弹窗（UX-01 / UX-07 / UX-08）：
 * - 实时探测目标端已有同名表，让用户看清覆盖爆炸半径后再确认；
 * - 若目标账号标记为「生产环境」，强制输入目标主机名解锁（物理约束防呆）。
 */
import type { CloneMode, PreflightReport } from "~/types/db";
import { engineLabel } from "~/utils/format";

const props = defineProps<{
  open: boolean;
  loading: boolean;
  error: string;
  report: PreflightReport | null;
  mode: CloneMode;
  parallelism: number;
  batchSize: number;
  isProdTarget: boolean;
  targetHost: string;
}>();

defineEmits<{
  "update:open": [value: boolean];
  confirm: [];
  "retry-preflight": [];
}>();

const prodConfirmInput = ref("");

const prodUnlocked = computed(() => {
  if (!props.isProdTarget) return true;
  return prodConfirmInput.value.trim() === props.targetHost.trim();
});

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) prodConfirmInput.value = "";
  }
);
</script>
