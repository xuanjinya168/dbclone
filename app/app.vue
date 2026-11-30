<template>
  <UApp>
    <div class="min-h-screen pb-32">
      <!-- 顶部 Studio 工作台导航头：品牌 + 全局同构引擎切换（UX-13）+ 亮/暗主题切换（UX-20） -->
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
            <!-- 全局单引擎分段切换：从物理约束上消灭源/目标异构配置错误（UX-13） -->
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

        <!-- 真实可交互的阶段状态导航条（替代原先 disabled 伪步骤条 UX-16） -->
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
                :class="selectedTableCount > 0 ? 'bg-info' : databases.length ? 'bg-warning' : 'bg-stone-400/70 dark:bg-stone-500/70'"
              />
              <span class="font-medium text-highlighted">2. 选择库表</span>
              <span class="text-muted tabular-nums">
                ({{ selectedDbCount }} 库 · {{ selectedTableCount }} 张表)
              </span>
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
        <!-- 同实例硬拦截警示条（UX-01） -->
        <UAlert
          v-if="sameEndpoint"
          color="error"
          variant="soft"
          icon="i-lucide-octagon-alert"
          title="源库与目标库指向同一数据库实例，已禁止覆盖克隆"
          :description="`源（${formatEndpoint(source)}）与目标（${formatEndpoint(target)}）等价。继续执行 DROP TABLE 会直接清空源表数据，请修改其中一侧的主机或端口。`"
        />

        <!-- 阶段一：源库 → 目标库连接配置（带明确方向流与角色区隔 UX-17） -->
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

      <!-- 吸底执行行动栏（About Face 4：选表与执行参数/破坏动作分层解耦 UX-07 / UX-16） -->
      <footer class="fixed inset-x-0 bottom-0 z-20 border-t border-default bg-elevated/95 backdrop-blur shadow-lg">
        <div class="max-w-[90rem] mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div class="min-w-0 space-y-0.5">
            <div class="flex flex-wrap items-center gap-2 text-xs">
              <span class="font-mono text-default">{{ formatEndpoint(source) }}</span>
              <UIcon name="i-lucide-arrow-right" class="size-3.5 text-error" />
              <span class="font-mono font-semibold text-highlighted">{{ formatEndpoint(target) }}</span>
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
            <UButton color="info" variant="soft" size="sm" @click="scrollToSection('section-monitor')">
              查看执行监控
            </UButton>
          </div>

          <div v-else class="flex flex-wrap items-center gap-2">
            <!-- 克隆模式选择：显式告知两种模式都会重建目标表 -->
            <div class="inline-flex items-center rounded-lg border border-default bg-muted p-0.5">
              <button
                type="button"
                class="px-2.5 py-1 rounded-md text-xs font-medium transition-colors"
                :class="cloneMode === 'full' ? 'bg-elevated text-highlighted shadow-xs' : 'text-muted hover:text-default'"
                @click="cloneMode = 'full'"
              >
                结构 + 数据
              </button>
              <button
                type="button"
                class="px-2.5 py-1 rounded-md text-xs font-medium transition-colors"
                :class="cloneMode === 'structure' ? 'bg-elevated text-highlighted shadow-xs' : 'text-muted hover:text-default'"
                @click="cloneMode = 'structure'"
              >
                仅结构（清空数据）
              </button>
            </div>

            <div class="flex items-center gap-1.5">
              <span class="text-xs text-muted">并行</span>
              <USelect v-model="parallelism" :items="parallelItems" value-key="value" size="sm" class="w-24" />
            </div>

            <div v-if="cloneMode === 'full'" class="flex items-center gap-1.5">
              <span class="text-xs text-muted">每批</span>
              <USelect v-model="batchSize" :items="batchItems" value-key="value" size="sm" class="w-28" />
            </div>

            <!-- 两个模式均执行 DROP TABLE，统一以 error 红呈现破坏性意符（UX-07） -->
            <UButton
              color="error"
              icon="i-lucide-flame"
              :disabled="Boolean(actionBlocker)"
              @click="openPreflight(selectedTableMap)"
            >
              {{ cloneMode === "structure" ? "预检并重建表结构" : "预检并覆盖克隆" }}
            </UButton>
          </div>
        </div>
      </footer>

      <!-- 保存常用账号弹窗（UX-09 & UX-20） -->
      <SaveAccountModal
        v-model:open="saveModalOpen"
        :default-name="saveDefaultName"
        :default-env="saveDefaultEnv"
        :existing-account="saveExistingAccount"
        @save="handleSaveAccount"
      />

      <!-- 执行前影响面预检与防呆确认弹窗（UX-01 / UX-07 / UX-08） -->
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

      <!-- 通用确认弹窗（用于删除账号、停止任务；Esc/遮罩自动 resolve(false)，UX-05） -->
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
 * DbClone 重构主工作台：
 * 围绕《用户故事地图》《设计心理学》《About Face 4》完成 3 个切片重构：
 * - Slice 1 (P0)：同实例硬阻断、真实终态与进度、密码缓存失效、配置变更联动清理、确认框 Promise 闭环、刷新续接活动任务；
 * - Slice 2 (P1)：顶栏单引擎约束、角色区分卡片、影响面预检弹窗、可搜可排选表区、一键重试失败表、吸底行动栏；
 * - Slice 3 (P2)：Norman 1-to-1 语义色 + 双主题切换、环境风险标签、表单微交互打磨。
 */
import type {
  AccountEnv,
  CloneMode,
  ConnStatus,
  DbAccount,
  DbConfig,
  DbEngine,
  PreflightReport,
  Side,
  SyncJob,
  TableInfo,
  ToastColor,
} from "~/types/db";
import {
  defaultPortOf,
  engineLabel,
  extractErrorMessage,
  formatEndpoint,
  formatRowsCompact,
  isSameEndpoint,
  normalizeHost,
} from "~/utils/format";

const engineTabs: { label: string; value: DbEngine }[] = [
  { label: "MySQL → MySQL", value: "mysql" },
  { label: "ClickHouse → ClickHouse", value: "clickhouse" },
];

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

// 全局单引擎（UX-13）与干净默认连接（移除硬编码私网 IP UX-19）
const engine = ref<DbEngine>("mysql");
const source = ref<DbConfig>({ engine: "mysql", host: "", port: 3306, username: "root", password: "" });
const target = ref<DbConfig>({ engine: "mysql", host: "127.0.0.1", port: 3306, username: "root", password: "" });
const sourceAccountId = ref("");
const targetAccountId = ref("");
const sourceStatus = ref<ConnStatus>({ state: "idle", message: "" });
const targetStatus = ref<ConnStatus>({ state: "idle", message: "" });

const databases = ref<string[]>([]);
const selectedDbs = ref<string[]>([]);
const dbTables = ref<Record<string, TableInfo[]>>({});
const selectedTables = ref<Record<string, string[]>>({});
const loadingTables = ref(false);
const tableHint = ref("还没有表列表");

const cloneMode = ref<CloneMode>("full");
const parallelism = ref(1);
const batchSize = ref(1000);

// 保存账号弹窗状态
const saveModalOpen = ref(false);
const saveModalSide = ref<Side>("source");
const saveDefaultName = ref("");
const saveDefaultEnv = ref<AccountEnv>("local");

// 预检确认弹窗状态
const preflightOpen = ref(false);
const preflightLoading = ref(false);
const preflightError = ref("");
const preflightReport = ref<PreflightReport | null>(null);
const preflightMap = ref<Record<string, string[]>>({});

// 异步请求序号：防止慢请求后发先至覆盖最新连接/库表/预检状态
const connSeq: Record<Side, number> = { source: 0, target: 0 };
let tablesSeq = 0;
let preflightSeq = 0;

watch(preflightOpen, (open) => {
  if (!open) {
    preflightSeq += 1;
    preflightLoading.value = false;
  }
});

const sameEndpoint = computed(() => isSameEndpoint(source.value, target.value));

const selectedTableMap = computed<Record<string, string[]>>(() =>
  Object.fromEntries(Object.entries(selectedTables.value).filter(([, list]) => list.length > 0))
);

const selectedDbCount = computed(() => Object.keys(selectedTableMap.value).length);

const selectedTableCount = computed(() =>
  Object.values(selectedTables.value).reduce((sum, list) => sum + list.length, 0)
);

const selectedEstimatedRows = computed(() => {
  let total = 0;
  for (const [db, names] of Object.entries(selectedTables.value)) {
    const rows = dbTables.value[db] || [];
    const lookup = new Map(rows.map((r) => [r.tableName, r.rowCount]));
    for (const name of names) total += lookup.get(name) || 0;
  }
  return total;
});

const saveExistingAccount = computed(() => {
  const id = saveModalSide.value === "source" ? sourceAccountId.value : targetAccountId.value;
  return accounts.value.find((a) => a.id === id) || null;
});

const isProdTarget = computed(() => {
  const acc = accounts.value.find((a) => a.id === targetAccountId.value);
  return acc?.env === "prod";
});

const actionBlocker = computed(() => {
  if (syncing.value) return "当前有任务正在执行，请先等待完成或停止";
  if (sameEndpoint.value) return "源库与目标库指向同一实例，已禁止执行";
  if (!source.value.host.trim() || !source.value.username.trim()) return "请先填写源库主机与用户名";
  if (sourceStatus.value.state === "stale") return "源库配置已修改，请重新测试并刷新库表";
  if (!target.value.host.trim() || !target.value.username.trim()) return "请先填写目标库主机与用户名";
  if (!selectedTableCount.value) return "请先在上方勾选至少一张要克隆的表";
  return "";
});

function configOf(side: Side): DbConfig {
  return side === "source" ? source.value : target.value;
}

function setStatus(side: Side, status: ConnStatus) {
  if (side === "source") sourceStatus.value = status;
  else targetStatus.value = status;
}

/** UX-03：清空旧的下游库与表状态，避免切源后拿旧表列表跨库执行。 */
function clearDownstreamScope() {
  tablesSeq += 1;
  loadingTables.value = false;
  databases.value = [];
  selectedDbs.value = [];
  dbTables.value = {};
  selectedTables.value = {};
  tableHint.value = "还没有表列表";
}

/** UX-13：全局切换引擎，同步重置两侧默认端口并解除不匹配的账号绑定。 */
function switchGlobalEngine(next: DbEngine) {
  if (next === engine.value || syncing.value) return;
  connSeq.source += 1;
  connSeq.target += 1;
  engine.value = next;
  const nextPort = defaultPortOf(next);
  const oldDefault = defaultPortOf(next === "mysql" ? "clickhouse" : "mysql");

  source.value = {
    ...source.value,
    engine: next,
    port: source.value.port === oldDefault || !source.value.port ? nextPort : source.value.port,
  };
  target.value = {
    ...target.value,
    engine: next,
    port: target.value.port === oldDefault || !target.value.port ? nextPort : target.value.port,
  };

  if (accounts.value.find((a) => a.id === sourceAccountId.value)?.engine !== next) {
    sourceAccountId.value = "";
  }
  if (accounts.value.find((a) => a.id === targetAccountId.value)?.engine !== next) {
    targetAccountId.value = "";
  }

  sourceStatus.value = { state: "idle", message: "" };
  targetStatus.value = { state: "idle", message: "" };
  clearDownstreamScope();
}

/** UX-03：用户手动修改任意连接字段时，立即将原“已连通”降级为“配置已改，请重测”，并清空过期源库表。 */
function onConfigEdit(side: Side, next: DbConfig) {
  const prev = configOf(side);
  const changed =
    prev.host !== next.host ||
    prev.port !== next.port ||
    prev.username !== next.username ||
    prev.password !== next.password;
  if (side === "source") source.value = { ...next, engine: engine.value };
  else target.value = { ...next, engine: engine.value };

  if (!changed) return;
  connSeq[side] += 1;
  const currentStatus = side === "source" ? sourceStatus.value : targetStatus.value;
  if (currentStatus.state === "ok" || currentStatus.state === "error" || currentStatus.state === "testing") {
    setStatus(side, { state: "stale", message: "配置已改，请重新测试" });
  }
  if (side === "source" && (databases.value.length > 0 || Object.keys(dbTables.value).length > 0)) {
    clearDownstreamScope();
  }
}

/** 选择或脱钩常用账号 */
function onAccountSelect(side: Side, id: string) {
  if (side === "source") sourceAccountId.value = id;
  else targetAccountId.value = id;

  if (!id) return;
  const account = accounts.value.find((item) => item.id === id);
  if (!account) return;

  connSeq[side] += 1;
  const next: DbConfig = {
    engine: engine.value,
    host: account.host,
    port: account.port || defaultPortOf(engine.value),
    username: account.username,
    password: account.password || "",
  };
  if (side === "source") {
    source.value = next;
    sourceStatus.value = { state: "idle", message: "" };
    clearDownstreamScope();
  } else {
    target.value = next;
    targetStatus.value = { state: "idle", message: "" };
  }
}

function guessDefaultEnv(host: string): AccountEnv {
  return normalizeHost(host) === "<loopback>" ? "local" : "test";
}

function openSave(side: Side) {
  const cfg = configOf(side);
  if (!cfg.host.trim() || !cfg.username.trim()) {
    showToast("请先填写主机地址和用户名", "warning");
    return;
  }
  const id = side === "source" ? sourceAccountId.value : targetAccountId.value;
  const existing = accounts.value.find((a) => a.id === id);
  saveModalSide.value = side;
  saveDefaultName.value = existing ? existing.name : `${cfg.username.trim()}@${cfg.host.trim()}:${cfg.port}`;
  saveDefaultEnv.value = existing?.env || guessDefaultEnv(cfg.host);
  saveModalOpen.value = true;
}

async function handleSaveAccount(payload: { mode: "update" | "create"; name: string; env: AccountEnv }) {
  const side = saveModalSide.value;
  const cfg = configOf(side);
  const currentId = side === "source" ? sourceAccountId.value : targetAccountId.value;
  try {
    const res = await $fetch<{ success: boolean; message?: string; data?: DbAccount }>("/api/accounts", {
      method: "POST",
      body: {
        id: payload.mode === "update" ? currentId || null : null,
        name: payload.name,
        env: payload.env,
        ...cfg,
      },
    });
    if (!res.success || !res.data) {
      showToast(res.message || "保存失败");
      return;
    }
    saveModalOpen.value = false;
    await loadAccounts();
    if (side === "source") sourceAccountId.value = res.data.id;
    else targetAccountId.value = res.data.id;
    showToast(payload.mode === "update" ? "常用账号已更新" : "已另存为新常用账号", "success");
  } catch (err) {
    showToast("保存账号失败", "error", extractErrorMessage(err));
  }
}

async function deleteAccount(side: Side) {
  const id = side === "source" ? sourceAccountId.value : targetAccountId.value;
  if (!id) return;
  const account = accounts.value.find((item) => item.id === id);
  const ok = await askConfirm(
    "删除常用账号",
    `确认从本地移除常用账号「${account ? account.name : id}」？这不会影响数据库本身。`,
    "error",
    "确认删除"
  );
  if (!ok) return;
  try {
    const res = await $fetch<{ success: boolean; message?: string }>(`/api/accounts/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (!res.success) {
      showToast(res.message || "删除失败");
      return;
    }
    // UX-20：两侧若关联了同一个已删账号，一并解除关联
    if (sourceAccountId.value === id) sourceAccountId.value = "";
    if (targetAccountId.value === id) targetAccountId.value = "";
    await loadAccounts();
    showToast("常用账号已删除", "success");
  } catch (err) {
    showToast("删除失败", "error", extractErrorMessage(err));
  }
}

/** 测连接：带请求序号防串台与 try/catch 兜底；源库测通后清空旧表并拉取新库列表（UX-03 / UX-10）。 */
async function testConnection(side: Side) {
  const seq = ++connSeq[side];
  const cfg = { ...configOf(side) };
  setStatus(side, { state: "testing", message: "正在测试连接…" });
  try {
    const res = await $fetch<{ success: boolean; message?: string }>("/api/test-connection", {
      method: "POST",
      body: cfg,
    });
    if (seq !== connSeq[side]) return;
    if (!res.success) {
      const msg = res.message || "连接失败";
      setStatus(side, { state: "error", message: msg });
      showToast(`${side === "source" ? "源库" : "目标库"}连接失败`, "error", msg);
      return;
    }
    if (side === "target") {
      setStatus("target", { state: "ok", message: "目标已连通" });
      showToast("目标数据库连接成功", "success");
      return;
    }
    clearDownstreamScope();
    const dbs = await $fetch<{ success: boolean; message?: string; data?: string[] }>("/api/databases", {
      method: "POST",
      body: cfg,
    });
    if (seq !== connSeq[side]) return;
    if (!dbs.success) {
      const msg = dbs.message || "已连通但读取数据库列表失败";
      setStatus("source", { state: "error", message: msg });
      showToast("获取数据库列表失败", "error", msg);
      return;
    }
    const list = dbs.data || [];
    databases.value = list;
    setStatus("source", { state: "ok", message: `已连通 · 共 ${list.length} 个业务库` });
    showToast(`源库已连通，加载了 ${list.length} 个数据库`, "success");
  } catch (err) {
    if (seq !== connSeq[side]) return;
    const msg = extractErrorMessage(err);
    setStatus(side, { state: "error", message: msg });
    showToast("请求异常", "error", msg);
  }
}

/** 加载所选库的表列表：默认不自动全选多张表，降低误触覆盖风险（UX-12）。 */
async function loadTables() {
  if (!selectedDbs.value.length || loadingTables.value) return;
  const seq = ++tablesSeq;
  const targetDbs = selectedDbs.value.slice();
  loadingTables.value = true;
  tableHint.value = "正在加载表结构元数据…";
  try {
    const res = await $fetch<{ success: boolean; message?: string; data?: Record<string, TableInfo[]> }>(
      "/api/tables-multi",
      {
        method: "POST",
        body: { sourceConfig: source.value, databases: targetDbs },
      }
    );
    if (seq !== tablesSeq) return;
    if (!res.success || !res.data) {
      tableHint.value = res.message || "加载表列表失败";
      dbTables.value = {};
      selectedTables.value = {};
      showToast("加载表列表失败", "error", res.message);
      return;
    }
    dbTables.value = res.data;
    const total = Object.values(res.data).reduce((s, list) => s + list.length, 0);
    // 只有 1 张表时自动帮用户勾选；多张表默认留空由用户明确勾选或点「全选可见」（防呆 UX-12）
    selectedTables.value = Object.fromEntries(
      Object.entries(res.data).map(([db, tables]) => [
        db,
        total === 1 ? tables.map((item) => item.tableName) : [],
      ])
    );
    tableHint.value = total === 0 ? "所选数据库下暂无可克隆的普通表" : "";
    showToast(`已加载 ${targetDbs.length} 个库，共 ${total} 张表`, "info");
  } catch (err) {
    if (seq !== tablesSeq) return;
    const msg = extractErrorMessage(err);
    tableHint.value = msg;
    dbTables.value = {};
    selectedTables.value = {};
    showToast("加载表列表异常", "error", msg);
  } finally {
    if (seq === tablesSeq) {
      loadingTables.value = false;
    }
  }
}

function buildEstimatedRowsMap(dbTableMap: Record<string, string[]>): Record<string, number> {
  const map: Record<string, number> = {};
  for (const [db, tables] of Object.entries(dbTableMap)) {
    const infoList = dbTables.value[db] || [];
    const lookup = new Map(infoList.map((i) => [i.tableName, i.rowCount]));
    for (const table of tables) {
      map[`${db}.${table}`] = lookup.get(table) || 0;
    }
  }
  return map;
}

/** UX-08：打开影响面预检弹窗，实时向目标端探测同名覆盖表。 */
function openPreflight(dbTableMap: Record<string, string[]>) {
  preflightMap.value = dbTableMap;
  preflightOpen.value = true;
  runPreflight();
}

async function runPreflight() {
  const seq = ++preflightSeq;
  preflightLoading.value = true;
  preflightError.value = "";
  preflightReport.value = null;
  try {
    const res = await $fetch<{ success: boolean; message?: string; data?: PreflightReport }>("/api/preflight", {
      method: "POST",
      body: {
        sourceConfig: source.value,
        targetConfig: target.value,
        dbTableMap: preflightMap.value,
      },
    });
    if (seq !== preflightSeq || !preflightOpen.value) return;
    if (!res.success || !res.data) {
      preflightError.value = res.message || "预检失败";
      return;
    }
    preflightReport.value = res.data;
    targetStatus.value = { state: "ok", message: "预检已连通" };
  } catch (err) {
    if (seq !== preflightSeq || !preflightOpen.value) return;
    preflightError.value = extractErrorMessage(err);
  } finally {
    if (seq === preflightSeq) {
      preflightLoading.value = false;
    }
  }
}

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

/** UX-11：一键仅重试上次失败或被取消的表（自动沿用上次克隆模式并经目标影响面预检）。 */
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
