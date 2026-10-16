<template>
  <UApp>
    <div class="max-w-[90rem] mx-auto px-6 py-8 pb-16">
      <p class="text-xs font-bold tracking-widest text-primary mb-1.5">库克隆</p>
      <h1 class="text-3xl font-semibold text-highlighted mb-1.5">DbClone</h1>
      <p class="text-muted mb-6">支持 MySQL→MySQL、ClickHouse→ClickHouse。按库勾选表后覆盖到目标库，可只同步表结构。目标表会被删除并重建。</p>

      <UStepper v-model="step" :items="steps" disabled class="w-full mb-6" />

      <div class="grid gap-3 md:grid-cols-2">
        <DbConnectionCard
          title="源数据库"
          icon="i-lucide-database"
          v-model:config="source"
          v-model:account-id="sourceAccountId"
          :accounts="accounts"
          :status="sourceStatus"
          @save="openSave('source')"
          @delete="deleteAccount('source')"
          @test="testConnection('source')"
        />
        <DbConnectionCard
          title="目标数据库"
          icon="i-lucide-server"
          test-color="success"
          v-model:config="target"
          v-model:account-id="targetAccountId"
          :accounts="accounts"
          :status="targetStatus"
          hint="目标库不存在时会自动创建，库名与源库相同。ClickHouse 会保留引擎、排序键、日期类型和字段/表注释。"
          @save="openSave('target')"
          @delete="deleteAccount('target')"
          @test="testConnection('target')"
        />
      </div>

      <UCard class="mt-3">
        <template #header>
          <div class="flex flex-wrap items-center justify-between gap-3">
            <strong>选择要同步的数据库</strong>
            <div class="flex flex-wrap gap-2">
              <UButton color="neutral" variant="outline" @click="selectedDbs = [...databases]">全选库</UButton>
              <UButton color="neutral" variant="outline" @click="selectedDbs = []">取消全选</UButton>
              <UButton @click="loadTables">加载表列表</UButton>
            </div>
          </div>
        </template>
        <UAlert
          v-if="!databases.length"
          color="neutral"
          variant="subtle"
          icon="i-lucide-database"
          title="还没有数据库列表"
          description="先测试源数据库连接，成功后会自动出现可勾选的库。"
        />
        <UCheckboxGroup
          v-else
          v-model="selectedDbs"
          :items="databases"
          variant="card"
          orientation="horizontal"
          :ui="{ fieldset: 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-2' }"
        />
      </UCard>

      <UCard class="mt-3">
        <template #header>
          <div class="flex flex-wrap items-center justify-between gap-3">
            <strong>选择要同步的表</strong>
            <div class="flex flex-wrap items-end gap-2">
              <UFormField label="并行" class="w-28">
                <USelect v-model="parallelism" :items="parallelItems" class="w-full" />
              </UFormField>
              <UFormField label="每批" class="w-32">
                <USelect v-model="batchSize" :items="batchItems" class="w-full" />
              </UFormField>
              <UButton color="neutral" variant="outline" @click="expandAllDbs">全部展开</UButton>
              <UButton color="neutral" variant="outline" @click="collapseAllDbs">全部收起</UButton>
              <UButton color="neutral" variant="outline" @click="selectAllTables">全选表</UButton>
              <UButton color="neutral" variant="outline" @click="clearTables">取消全选</UButton>
              <UButton color="neutral" :disabled="!selectedTableCount || syncing" @click="startSync('structure')">同步表结构</UButton>
              <UButton color="error" :disabled="!selectedTableCount || syncing" @click="startSync('full')">同步结构和数据</UButton>
            </div>
          </div>
        </template>
        <UAlert
          v-if="!Object.keys(dbTables).length"
          color="neutral"
          variant="subtle"
          icon="i-lucide-table"
          :title="tableHint"
          description="勾选上一步的数据库，再点「加载表列表」。"
        />
        <div v-for="(tables, db) in dbTables" :key="db" class="mb-5 last:mb-0 border-s-2 border-primary ps-3">
          <div class="flex items-center gap-2 mb-3">
            <UCheckbox
              :model-value="isDbAllChecked(db)"
              :indeterminate="isDbPartial(db)"
              @update:model-value="toggleDbGroup(db, $event === true)"
            />
            <button type="button" class="flex items-center gap-1.5 min-w-0 text-left" @click="toggleDbCollapse(db)">
              <UIcon
                :name="isDbCollapsed(db) ? 'i-lucide-chevron-right' : 'i-lucide-chevron-down'"
                class="size-4 text-muted shrink-0"
              />
              <span class="font-semibold">{{ db }}</span>
              <span class="text-xs text-muted">({{ tables.length }} 张表，已选 {{ (selectedTables[db] || []).length }})</span>
            </button>
          </div>
          <UCheckboxGroup
            v-show="!isDbCollapsed(db)"
            :model-value="selectedTables[db] || []"
            :items="tableItems(db)"
            variant="card"
            orientation="horizontal"
            :ui="{ fieldset: 'grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2' }"
            @update:model-value="selectedTables[db] = $event"
          />
        </div>
      </UCard>

      <UCard v-if="job" class="mt-3">
        <template #header>
          <div class="flex flex-wrap items-center justify-between gap-3">
            <strong>{{ job.syncMode === "structure" ? "表结构同步进度" : "同步进度" }}</strong>
            <div class="flex flex-wrap gap-2">
              <UButton v-if="job.status === 'running'" color="warning" @click="control('pause')">暂停</UButton>
              <UButton v-if="job.status === 'paused'" @click="control('resume')">继续</UButton>
              <UButton v-if="job.status === 'running' || job.status === 'paused'" color="error" @click="stopSync">停止</UButton>
            </div>
          </div>
        </template>
        <div class="flex items-center justify-between gap-3 mb-3">
          <div>{{ job.message }}</div>
          <div class="text-xs text-muted">{{ job.finishedTables }} / {{ job.totalTables }}</div>
        </div>
        <UProgress :model-value="percent" :color="progressColor" size="lg" status />
        <UTable class="mt-4" :data="jobRows" :columns="jobColumns">
          <template #status-cell="{ row }">
            <UBadge :color="row.original.statusColor" variant="subtle">{{ row.original.status }}</UBadge>
          </template>
        </UTable>
      </UCard>

      <UModal
        v-model:open="modalOpen"
        title="保存常用账号"
        description="将保存当前卡片里的主机、端口、用户名和密码。"
      >
        <template #body>
          <UFormField label="账号名称">
            <UInput v-model="accountName" autofocus class="w-full" />
          </UFormField>
        </template>
        <template #footer="{ close }">
          <div class="flex justify-end gap-2 w-full">
            <UButton color="neutral" variant="outline" @click="close()">取消</UButton>
            <UButton @click="confirmSave">保存</UButton>
          </div>
        </template>
      </UModal>

      <UModal v-model:open="confirmOpen" :title="confirmTitle" :description="confirmDesc">
        <template #footer>
          <div class="flex justify-end gap-2 w-full">
            <UButton color="neutral" variant="outline" @click="resolveConfirm(false)">取消</UButton>
            <UButton :color="confirmColor" @click="resolveConfirm(true)">确认</UButton>
          </div>
        </template>
      </UModal>
    </div>
  </UApp>
</template>

<script setup lang="ts">
/**
 * 同步工具首页。
 * 流程：配连接 → 测源库拿到库列表 → 勾库加载表 → 勾表后启动同步并轮询进度。
 * 页面只做编排；账号、确认框、任务轮询分别在 composables 里。
 *
 * 提示：这里有 await useAccounts()，不要再用 function 声明和自动导入重名的函数
 *（例如 function notify），编译器会报 Identifier has already been declared。
 */
import type { DbAccount, DbConfig, Side, SyncJob, TableInfo, ToastColor } from "~/types/db";

const steps = [
  { value: 1, title: "配置连接", icon: "i-lucide-plug" },
  { value: 2, title: "选择数据库", icon: "i-lucide-database" },
  { value: 3, title: "选择表", icon: "i-lucide-table" },
  { value: 4, title: "执行同步", icon: "i-lucide-refresh-cw" },
];
const parallelItems = [
  { label: "1 张表", value: 1 },
  { label: "2 张表", value: 2 },
  { label: "4 张表", value: 4 },
  { label: "8 张表", value: 8 },
];
const batchItems = [
  { label: "500 行", value: 500 },
  { label: "1000 行", value: 1000 },
  { label: "2000 行", value: 2000 },
  { label: "5000 行", value: 5000 },
];

const toast = useToast();
// 用 const 箭头函数，避免和 <script setup> + await 的预声明冲突
const showToast = (title: string, color: ToastColor = "error", description?: string) => {
  toast.add({ title, description, color });
};

const { confirmOpen, confirmTitle, confirmDesc, confirmColor, askConfirm, resolveConfirm } = useConfirm();
const { accounts, loadAccounts } = await useAccounts();
const { job, syncing, percent, progressColor, jobRows, beginJob, attachJob, failStart, control } = useSyncJob(showToast);

const source = ref<DbConfig>({ engine: "mysql", host: "192.168.124.200", port: 3306, username: "root", password: "" });
const target = ref<DbConfig>({ engine: "mysql", host: "127.0.0.1", port: 3306, username: "root", password: "" });
const sourceAccountId = ref("");
const targetAccountId = ref("");
const sourceStatus = ref("");
const targetStatus = ref("");
const step = ref(1);
const databases = ref<string[]>([]);
const selectedDbs = ref<string[]>([]);
const dbTables = ref<Record<string, TableInfo[]>>({});
const selectedTables = ref<Record<string, string[]>>({});
const collapsedDbs = ref<Record<string, boolean>>({});
const tableHint = ref("还没有表列表");
const parallelism = ref(1);
const batchSize = ref(1000);
const modalOpen = ref(false);
const modalSide = ref<Side>("source");
const accountName = ref("");

const selectedTableCount = computed(() =>
  Object.values(selectedTables.value).reduce((sum, tables) => sum + tables.length, 0)
);

// 源/目标两套状态结构一样，用 side 取值，避免 if/else 复制四遍
function configOf(side: Side) {
  return side === "source" ? source.value : target.value;
}

function accountIdOf(side: Side) {
  return side === "source" ? sourceAccountId.value : targetAccountId.value;
}

function setAccountId(side: Side, id: string) {
  if (side === "source") sourceAccountId.value = id;
  else targetAccountId.value = id;
}

function setStatus(side: Side, text: string) {
  if (side === "source") sourceStatus.value = text;
  else targetStatus.value = text;
}

/** 下拉选中常用账号后，把该账号的连接信息填进对应卡片 */
function applyAccount(side: Side, id: string) {
  const account = accounts.value.find((item) => item.id === id);
  if (!account) return;
  const next = {
    engine: account.engine === "clickhouse" ? "clickhouse" : "mysql",
    host: account.host,
    port: account.port,
    username: account.username,
    password: account.password || "",
  } as DbConfig;
  if (side === "source") source.value = next;
  else target.value = next;
}

watch(sourceAccountId, (id) => applyAccount("source", id));
watch(targetAccountId, (id) => applyAccount("target", id));

/** 把后端的表列表转成 UCheckboxGroup 需要的 { label, value } */
function tableItems(db: string) {
  return (dbTables.value[db] || []).map((item) => ({
    label: item.tableName,
    description: `${item.rowCount} 行`,
    value: item.tableName,
  }));
}

function isDbAllChecked(db: string) {
  const tables = dbTables.value[db] || [];
  return tables.length > 0 && (selectedTables.value[db] || []).length === tables.length;
}

function isDbPartial(db: string) {
  const selected = (selectedTables.value[db] || []).length;
  const total = (dbTables.value[db] || []).length;
  return selected > 0 && selected < total;
}

function toggleDbGroup(db: string, checked: boolean) {
  selectedTables.value[db] = checked ? (dbTables.value[db] || []).map((item) => item.tableName) : [];
}

function isDbCollapsed(db: string) {
  return !!collapsedDbs.value[db];
}

function toggleDbCollapse(db: string) {
  collapsedDbs.value[db] = !collapsedDbs.value[db];
}

function expandAllDbs() {
  collapsedDbs.value = {};
}

function collapseAllDbs() {
  collapsedDbs.value = Object.fromEntries(Object.keys(dbTables.value).map((db) => [db, true]));
}

function selectAllTables() {
  selectedTables.value = Object.fromEntries(
    Object.entries(dbTables.value).map(([db, tables]) => [db, tables.map((item) => item.tableName)])
  );
}

function clearTables() {
  selectedTables.value = Object.fromEntries(Object.keys(dbTables.value).map((db) => [db, []]));
}

/** 打开「保存常用账号」弹窗，默认名用 user@host:port */
function openSave(side: Side) {
  const config = configOf(side);
  if (!config.host || !config.username) {
    showToast("请先填写主机地址和用户名", "warning");
    return;
  }
  const existing = accounts.value.find((item) => item.id === accountIdOf(side));
  modalSide.value = side;
  accountName.value = existing ? existing.name : `${config.username}@${config.host}:${config.port}`;
  modalOpen.value = true;
}

async function confirmSave() {
  const name = accountName.value.trim();
  if (!name) {
    showToast("账号名称不能为空", "warning");
    return;
  }
  const config = configOf(modalSide.value);
  const res = await $fetch<{ success: boolean; message?: string; data?: DbAccount }>("/api/accounts", {
    method: "POST",
    body: { id: accountIdOf(modalSide.value) || null, name, ...config },
  });
  if (!res.success || !res.data) {
    showToast(res.message || "保存失败");
    return;
  }
  modalOpen.value = false;
  await loadAccounts();
  setAccountId(modalSide.value, res.data.id);
  showToast("账号已保存", "success");
}

async function deleteAccount(side: Side) {
  const id = accountIdOf(side);
  const account = accounts.value.find((item) => item.id === id);
  if (!id) {
    showToast("请先选择要删除的常用账号", "warning");
    return;
  }
  const ok = await askConfirm("删除常用账号", `确认删除常用账号「${account ? account.name : id}」？`, "error");
  if (!ok) return;
  const res = await $fetch<{ success: boolean; message?: string }>(`/api/accounts/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (!res.success) {
    showToast(res.message || "删除失败");
    return;
  }
  setAccountId(side, "");
  await loadAccounts();
  showToast("账号已删除", "success");
}

/** 源库测通后自动拉库列表，并推进到第 2 步 */
async function testConnection(side: Side) {
  setStatus(side, "测试中...");
  const res = await $fetch<{ success: boolean; message?: string }>("/api/test-connection", {
    method: "POST",
    body: configOf(side),
  });
  if (!res.success) {
    setStatus(side, `✗ ${res.message || "连接失败"}`);
    showToast(res.message || "连接失败");
    return;
  }
  setStatus(side, "✓ 连接成功");
  if (side !== "source") return;
  step.value = 2;
  const dbs = await $fetch<{ success: boolean; data: string[] }>("/api/databases", {
    method: "POST",
    body: configOf(side),
  });
  if (dbs.success) databases.value = dbs.data || [];
}

async function loadTables() {
  if (!selectedDbs.value.length) {
    showToast("请至少选择一个数据库", "warning");
    return;
  }
  tableHint.value = "正在加载表列表";
  step.value = 3;
  const res = await $fetch<{ success: boolean; message?: string; data?: Record<string, TableInfo[]> }>("/api/tables-multi", {
    method: "POST",
    body: { sourceConfig: source.value, databases: selectedDbs.value },
  });
  if (!res.success || !res.data) {
    tableHint.value = res.message || "加载失败";
    dbTables.value = {};
    showToast(res.message || "加载失败");
    return;
  }
  dbTables.value = res.data;
  selectedTables.value = Object.fromEntries(
    Object.entries(res.data).map(([db, tables]) => [db, tables.map((item) => item.tableName)])
  );
  collapsedDbs.value = {};
  tableHint.value = "";
}

/** 确认后 beginJob 清空旧任务，再 POST /api/sync；成功后 attachJob 才会开始轮询 */
async function startSync(mode: "full" | "structure" = "full") {
  const dbTableMap = Object.fromEntries(Object.entries(selectedTables.value).filter(([, tables]) => tables.length));
  const dbCount = Object.keys(dbTableMap).length;
  if (!selectedTableCount.value) {
    showToast("请至少选择一个表", "warning");
    return;
  }
  const srcEngine = source.value.engine === "clickhouse" ? "clickhouse" : "mysql";
  const tgtEngine = target.value.engine === "clickhouse" ? "clickhouse" : "mysql";
  if (srcEngine !== tgtEngine) {
    showToast("源库和目标库类型必须相同。当前支持 MySQL→MySQL 或 ClickHouse→ClickHouse", "warning");
    return;
  }
  const structureOnly = mode === "structure";
  const engineLabel = srcEngine === "clickhouse" ? "ClickHouse" : "MySQL";
  const ok = await askConfirm(
    structureOnly ? "确认同步表结构" : "确认同步结构和数据",
    structureOnly
      ? `将把 ${dbCount} 个 ${engineLabel} 库中的 ${selectedTableCount.value} 张表的结构覆盖到目标。目标库不存在将自动创建，目标表将被删除并重建为空表，不会拷贝数据。`
      : `将把 ${dbCount} 个 ${engineLabel} 库中的 ${selectedTableCount.value} 张表同步到目标。并行 ${parallelism.value} 张表，每批 ${batchSize.value} 行。目标库不存在将自动创建，目标表将被删除并重建。`,
    "error"
  );
  if (!ok) return;
  step.value = 4;
  beginJob(selectedTableCount.value);
  const res = await $fetch<{ success: boolean; message?: string; jobId?: string; data?: SyncJob }>("/api/sync", {
    method: "POST",
    body: {
      sourceConfig: source.value,
      targetConfig: target.value,
      dbTableMap,
      parallelism: parallelism.value,
      batchSize: batchSize.value,
      syncMode: mode,
    },
  });
  if (!res.success) {
    failStart();
    showToast(res.message || "启动同步失败");
    return;
  }
  attachJob(res.jobId || "", res.data);
}

async function stopSync() {
  const ok = await askConfirm("停止同步", "当前表会在本批提交后中断，目标表可能不完整，剩余表将取消。", "error");
  if (ok) await control("stop");
}

onMounted(loadAccounts);
</script>
