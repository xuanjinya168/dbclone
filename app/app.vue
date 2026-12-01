<template>
  <UApp>
    <div class="min-h-screen pb-32">
      <!-- 顶部 Studio 工作台导航头 -->
      <header class="sticky top-0 z-20 border-b border-default bg-default/90 backdrop-blur">
        <div class="max-w-[90rem] mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-3 min-w-0">
            <div
              class="size-9 rounded-xl bg-primary text-white flex items-center justify-center shadow-xs shrink-0"
              aria-hidden="true"
            >
              <UIcon name="i-lucide-database-zap" class="size-5" />
            </div>
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <h1 class="text-lg font-semibold text-highlighted leading-tight">DbClone</h1>
                <UBadge color="neutral" variant="subtle" size="xs">同构覆盖克隆</UBadge>
              </div>
              <p class="text-xs text-muted truncate">
                将源库表结构或数据覆盖重建至同类型目标库（执行前会先 DROP 同名目标表）
              </p>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2.5">
            <div
              class="inline-flex items-center rounded-lg border border-default bg-muted p-0.5"
              role="radiogroup"
              aria-label="数据库引擎"
            >
              <button
                v-for="eng in engineTabs"
                :key="eng.value"
                type="button"
                role="radio"
                :aria-checked="engine === eng.value"
                :disabled="syncing"
                class="px-3 py-1 rounded-md text-xs font-medium transition-all disabled:opacity-50"
                :class="
                  engine === eng.value
                    ? 'bg-elevated text-highlighted shadow-xs'
                    : 'text-muted hover:text-default'
                "
                @click="switchGlobalEngine(eng.value)"
              >
                {{ eng.label }}
              </button>
            </div>

            <UColorModeButton size="sm" variant="outline" color="neutral" />
          </div>
        </div>

        <!-- 真实可交互的 3 阶段导航条 -->
        <div class="border-t border-muted/80 bg-muted/40">
          <div class="max-w-[90rem] mx-auto px-4 sm:px-6 py-2 flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              class="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors hover:bg-accented"
              @click="scrollToSection('section-conn')"
            >
              <span
                class="size-2 rounded-full"
                :class="
                  sameEndpoint
                    ? 'bg-error'
                    : sourceStatus.state === 'ok' && targetStatus.state === 'ok'
                      ? 'bg-success'
                      : sourceStatus.state === 'ok'
                        ? 'bg-info'
                        : 'bg-stone-400/70 dark:bg-stone-500/70'
                "
              />
              <span class="font-medium text-highlighted">1. 连接配置</span>
              <span class="text-muted hidden sm:inline">
                ({{ sourceStatus.state === "ok" ? "源已连" : "源未测" }} / {{ targetStatus.state === "ok" ? "目标已连" : "目标待测" }})
              </span>
            </button>

            <UIcon name="i-lucide-chevron-right" class="size-3.5 text-dimmed" />

            <button
              type="button"
              class="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors hover:bg-accented"
              @click="scrollToSection('section-tables')"
            >
              <span
                class="size-2 rounded-full"
                :class="
                  selectedTableCount > 0
                    ? 'bg-info'
                    : databases.length
                      ? 'bg-warning'
                      : 'bg-stone-400/70 dark:bg-stone-500/70'
                "
              />
              <span class="font-medium text-highlighted">2. 选择库表</span>
              <span class="text-muted tabular-nums">({{ selectedDbCount }} 库 · {{ selectedTableCount }} 张表)</span>
            </button>

            <UIcon name="i-lucide-chevron-right" class="size-3.5 text-dimmed" />

            <button
              type="button"
              :disabled="!job"
              class="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors enabled:hover:bg-accented disabled:opacity-45"
              @click="scrollToSection('section-monitor')"
            >
              <span
                class="size-2 rounded-full"
                :class="
                  syncing
                    ? 'bg-info animate-pulse'
                    : job?.status === 'success'
                      ? 'bg-success'
                      : job?.status === 'failed'
                        ? 'bg-error'
                        : job?.status === 'partial_failed'
                          ? 'bg-warning'
                          : 'bg-stone-400/70 dark:bg-stone-500/70'
                "
              />
              <span class="font-medium text-highlighted">3. 执行监控</span>
              <span v-if="job" class="text-muted tabular-nums">({{ percent }}%)</span>
              <span v-else class="text-muted">(尚未运行)</span>
            </button>
          </div>
        </div>
      </header>

      <main class="max-w-[90rem] mx-auto px-4 sm:px-6 pt-5 space-y-5">
        <UAlert
          v-if="sameEndpoint"
          color="error"
          variant="soft"
          icon="i-lucide-octagon-alert"
          title="源库与目标库指向同一数据库实例，已禁止覆盖克隆"
          :description="`源（${formatEndpoint(source)}）与目标（${formatEndpoint(target)}）等价。继续执行 DROP TABLE 会直接清空源表数据，请修改其中一侧的主机或端口。`"
        />

        <!-- 阶段一：源库 → 目标库连接配置 -->
        <section id="section-conn" class="scroll-mt-28">
          <div class="grid gap-3 lg:grid-cols-[1fr_auto_1fr] items-stretch">
            <DbConnectionCard
              side="source"
              :config="source"
              :account-id="sourceAccountId"
              :accounts="accounts"
              :status="sourceStatus"
              :dirty="isAccountDirty(source, sourceAccountId)"
              :disabled="syncing"
              hint="仅执行只读查询（SHOW DATABASES / SHOW CREATE TABLE / SELECT），不会修改源库任何数据。"
              @update:config="onConfigEdit('source', $event)"
              @update:account-id="onAccountSelect('source', $event)"
              @save="openSave('source')"
              @delete="deleteAccount('source')"
              @test="testConnection('source')"
            />

            <div class="flex lg:flex-col items-center justify-center gap-1 py-1 text-muted select-none">
              <div class="size-9 rounded-full border border-default bg-elevated flex items-center justify-center shadow-xs">
                <UIcon name="i-lucide-arrow-right" class="size-4 text-primary hidden lg:block" />
                <UIcon name="i-lucide-arrow-down" class="size-4 text-primary lg:hidden" />
              </div>
              <span class="text-[11px] font-medium">{{ engineLabel(engine) }}</span>
            </div>

            <DbConnectionCard
              side="target"
              :config="target"
              :account-id="targetAccountId"
              :accounts="accounts"
              :status="targetStatus"
              :dirty="isAccountDirty(target, targetAccountId)"
              :disabled="syncing"
              hint="目标库不存在时会自动创建（同名）。ClickHouse 保留引擎、排序键、日期类型及字段/表注释。"
              @update:config="onConfigEdit('target', $event)"
              @update:account-id="onAccountSelect('target', $event)"
              @save="openSave('target')"
              @delete="deleteAccount('target')"
              @test="testConnection('target')"
            />
          </div>
        </section>

        <!-- 阶段二：选库与选表工作区 -->
        <section id="section-tables" class="scroll-mt-28">
          <TableSelectionPanel
            :databases="databases"
            :selected-dbs="selectedDbs"
            :db-tables="dbTables"
            :selected-tables="selectedTables"
            :loading-tables="loadingTables"
            :table-hint="tableHint"
            :clone-mode="cloneMode"
            :disabled="syncing"
            @update:selected-dbs="selectedDbs = $event"
            @update:selected-tables="selectedTables = $event"
            @load-tables="loadTables"
          />
        </section>

        <!-- 阶段三：执行监控与失败重试闭环 -->
        <section v-if="job" id="section-monitor" class="scroll-mt-28">
          <ExecutionMonitor
            :job="job"
            :syncing="syncing"
            :controlling="controlling"
            :poll-error="pollError"
            :percent="percent"
            :progress-color="progressColor"
            :counts="summaryCounts"
            :rows="jobRows"
            :retryable-count="retryableCount"
            @pause="control('pause')"
            @resume="control('resume')"
            @stop="stopSync"
            @retry-failed="retryUnfinished"
            @back-to-select="scrollToSection('section-tables')"
          />
        </section>
      </main>

      <ActionFooterBar
        v-model:clone-mode="cloneMode"
        v-model:parallelism="parallelism"
        v-model:batch-size="batchSize"
        :source-label="formatEndpoint(source)"
        :target-label="formatEndpoint(target)"
        :selected-db-count="selectedDbCount"
        :selected-table-count="selectedTableCount"
        :selected-estimated-rows="selectedEstimatedRows"
        :action-blocker="actionBlocker"
        :syncing="syncing"
        :percent="percent"
        @execute="openPreflight(selectedTableMap)"
        @jump-monitor="scrollToSection('section-monitor')"
      />

      <SaveAccountModal
        v-model:open="saveModalOpen"
        :default-name="saveDefaultName"
        :default-env="saveDefaultEnv"
        :existing-account="saveExistingAccount"
        @save="handleSaveAccount"
      />

      <PreflightModal
        v-model:open="preflightOpen"
        :loading="preflightLoading"
        :error="preflightError"
        :report="preflightReport"
        :mode="cloneMode"
        :parallelism="parallelism"
        :batch-size="batchSize"
        :is-prod-target="isProdTarget"
        :target-host="target.host"
        @retry-preflight="runPreflight"
        @confirm="confirmStartSync"
      />

      <UModal v-model:open="confirmOpen" :title="confirmTitle" :description="confirmDesc">
        <template #footer>
          <div class="flex justify-end gap-2 w-full">
            <UButton color="neutral" variant="outline" @click="resolveConfirm(false)">取消</UButton>
            <UButton :color="confirmColor" @click="resolveConfirm(true)">{{ confirmLabel }}</UButton>
          </div>
        </template>
      </UModal>
    </div>
  </UApp>
</template>

<script setup lang="ts">
/**
 * DbClone 根视图：仅做工作台拼装与顶层协作。
 * 具体业务状态机分别封装在 useAccounts / useCloneWorkspace / usePreflight / useSyncJob / useConfirm 中。
 */
import type { CloneMode, DbEngine, SyncJob, ToastColor } from "~/types/db";
import { formatEndpoint } from "#shared/utils/endpoint";
import { engineLabel, extractErrorMessage } from "~/utils/format";

const engineTabs: { label: string; value: DbEngine }[] = [
  { label: "MySQL → MySQL", value: "mysql" },
  { label: "ClickHouse → ClickHouse", value: "clickhouse" },
];

const toast = useToast();
const showToast = (title: string, color: ToastColor = "error", description?: string) => {
  toast.add({ title, description, color });
};

const { confirmOpen, confirmTitle, confirmDesc, confirmColor, confirmLabel, askConfirm, resolveConfirm } =
  useConfirm();
const { accounts, loadAccounts, isAccountDirty } = await useAccounts();
const {
  job,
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
} = useSyncJob(showToast);

const {
  engine,
  source,
  target,
  sourceAccountId,
  targetAccountId,
  sourceStatus,
  targetStatus,
  databases,
  selectedDbs,
  dbTables,
  selectedTables,
  loadingTables,
  tableHint,
  saveModalOpen,
  saveDefaultName,
  saveDefaultEnv,
  saveExistingAccount,
  sameEndpoint,
  selectedTableMap,
  selectedDbCount,
  selectedTableCount,
  selectedEstimatedRows,
  isProdTarget,
  actionBlocker,
  switchGlobalEngine,
  onConfigEdit,
  onAccountSelect,
  openSave,
  handleSaveAccount,
  deleteAccount,
  testConnection,
  loadTables,
  buildEstimatedRowsMap,
} = useCloneWorkspace({ accounts, loadAccounts, syncing, showToast, askConfirm });

const {
  preflightOpen,
  preflightLoading,
  preflightError,
  preflightReport,
  preflightMap,
  openPreflight,
  runPreflight,
} = usePreflight({ source, target, targetStatus });

const cloneMode = ref<CloneMode>("full");
const parallelism = ref(1);
const batchSize = ref(1000);

async function confirmStartSync() {
  const dbTableMap = preflightMap.value;
  const totalTables = Object.values(dbTableMap).reduce((sum, list) => sum + list.length, 0);
  if (!totalTables) return;

  preflightOpen.value = false;
  beginJob(totalTables, cloneMode.value);
  await nextTick();
  scrollToSection("section-monitor");

  try {
    const res = await $fetch<{ success: boolean; message?: string; jobId?: string; data?: SyncJob }>("/api/sync", {
      method: "POST",
      body: {
        sourceConfig: source.value,
        targetConfig: target.value,
        dbTableMap,
        estimatedRowsMap: buildEstimatedRowsMap(dbTableMap),
        parallelism: parallelism.value,
        batchSize: batchSize.value,
        syncMode: cloneMode.value,
      },
    });
    if (!res.success || !res.jobId) {
      failStart(res.message);
      showToast("启动克隆失败", "error", res.message);
      return;
    }
    attachJob(res.jobId, res.data);
  } catch (err) {
    const msg = extractErrorMessage(err);
    failStart(msg);
    showToast("启动克隆异常", "error", msg);
  }
}

function retryUnfinished() {
  if (!retryableCount.value) return;
  if (sameEndpoint.value) {
    showToast("源库与目标库指向同一实例，已禁止重试", "error");
    return;
  }
  if (!source.value.host.trim() || !target.value.host.trim()) {
    showToast("请先确认上方源库与目标库连接配置完整", "warning");
    scrollToSection("section-conn");
    return;
  }
  if (job.value?.syncMode) {
    cloneMode.value = job.value.syncMode;
  }
  openPreflight(retryableTableMap.value);
}

async function stopSync() {
  const ok = await askConfirm(
    "确认停止克隆",
    "正在写入的表会在当前批次提交后中断（该表数据可能不完整），其余排队中的表将标记为已取消。",
    "error",
    "确认停止"
  );
  if (ok) await control("stop");
}

function scrollToSection(id: string) {
  if (!import.meta.client) return;
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

onMounted(async () => {
  const restored = await restoreActiveJob();
  if (restored) {
    await nextTick();
    scrollToSection("section-monitor");
  }
});
</script>
