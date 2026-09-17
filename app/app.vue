<template>
  <div class="page-wrap">
    <p class="kicker">NUXT · VUE 3</p>
    <h1>MySQL 数据库同步工具</h1>
    <p class="lead">按库勾选表后，将源库表结构与数据覆盖到目标库。目标表会被删除并重建。</p>

    <ol class="step-bar">
      <li v-for="item in steps" :key="item.value" class="step" :class="{ 'is-current': step === item.value, 'is-done': step > item.value }">
        <span>{{ item.value }}</span>{{ item.label }}
      </li>
    </ol>

    <div class="grid-2">
      <section class="card">
        <div class="card-head source">源数据库</div>
        <div class="card-body">
          <ConnectionFields
            v-model:config="source"
            v-model:account-id="sourceAccountId"
            :accounts="accounts"
            @save="openSave('source')"
            @delete="deleteAccount('source')"
          />
          <button class="btn-brand" type="button" @click="testConnection('source')">测试连接</button>
          <span class="status" :class="statusClass(sourceStatus)">{{ sourceStatus }}</span>
        </div>
      </section>

      <section class="card">
        <div class="card-head target">目标数据库</div>
        <div class="card-body">
          <ConnectionFields
            v-model:config="target"
            v-model:account-id="targetAccountId"
            :accounts="accounts"
            @save="openSave('target')"
            @delete="deleteAccount('target')"
          />
          <button class="btn-ok" type="button" @click="testConnection('target')">测试连接</button>
          <span class="status" :class="statusClass(targetStatus)">{{ targetStatus }}</span>
          <p class="hint">目标库不存在时会自动创建，库名与源库相同。</p>
        </div>
      </section>
    </div>

    <section class="card mt-3">
      <div class="toolbar">
        <strong>选择要同步的数据库</strong>
        <div class="inline">
          <button class="btn-ghost" type="button" @click="selectedDbs = [...databases]">全选库</button>
          <button class="btn-ghost" type="button" @click="selectedDbs = []">取消全选</button>
          <button class="btn-brand" type="button" @click="loadTables">加载表列表</button>
        </div>
      </div>
      <div class="card-body">
        <div v-if="!databases.length" class="empty">
          <strong>还没有数据库列表</strong>
          <p>先测试源数据库连接，成功后会自动出现可勾选的库。</p>
        </div>
        <div v-else class="db-grid">
          <label v-for="db in databases" :key="db" class="chip">
            <input type="checkbox" :value="db" v-model="selectedDbs">
            {{ db }}
          </label>
        </div>
      </div>
    </section>

    <section class="card mt-3">
      <div class="toolbar">
        <strong>选择要同步的表</strong>
        <div class="inline">
          <label class="hint">
            并行
            <select v-model.number="parallelism">
              <option :value="1">1 张表</option>
              <option :value="2">2 张表</option>
              <option :value="4">4 张表</option>
              <option :value="8">8 张表</option>
            </select>
          </label>
          <label class="hint">
            每批
            <select v-model.number="batchSize">
              <option :value="500">500 行</option>
              <option :value="1000">1000 行</option>
              <option :value="2000">2000 行</option>
              <option :value="5000">5000 行</option>
            </select>
          </label>
          <button class="btn-ghost" type="button" @click="selectAllTables">全选表</button>
          <button class="btn-ghost" type="button" @click="clearTables">取消全选</button>
          <button class="btn-danger" type="button" :disabled="!selectedTableCount || syncing" @click="startSync">开始同步</button>
        </div>
      </div>
      <div class="card-body">
        <div v-if="!Object.keys(dbTables).length" class="empty">
          <strong>{{ tableHint }}</strong>
          <p>勾选上一步的数据库，再点「加载表列表」。</p>
        </div>
        <div v-for="(tables, db) in dbTables" :key="db" class="db-group">
          <h3>
            <label>
              <input type="checkbox" :checked="isDbAllChecked(db)" @change="toggleDbGroup(db, ($event.target as HTMLInputElement).checked)">
              <span>{{ db }}</span>
              <small>({{ tables.length }} 张表)</small>
            </label>
          </h3>
          <div class="table-grid">
            <label v-for="table in tables" :key="table.tableName" class="table-item">
              <input type="checkbox" :value="table.tableName" v-model="selectedTables[db]">
              {{ table.tableName }}
              <small>{{ table.rowCount }}行</small>
            </label>
          </div>
        </div>
      </div>
    </section>

    <section v-if="job" class="card mt-3">
      <div class="toolbar">
        <strong>同步进度</strong>
        <div class="inline">
          <button v-if="job.status === 'running'" class="btn-warn" type="button" @click="control('pause')">暂停</button>
          <button v-if="job.status === 'paused'" class="btn-brand" type="button" @click="control('resume')">继续</button>
          <button v-if="job.status === 'running' || job.status === 'paused'" class="btn-danger" type="button" @click="control('stop')">停止</button>
        </div>
      </div>
      <div class="card-body">
        <div class="toolbar" style="border:0;padding:0 0 8px;background:transparent">
          <div>{{ job.message }}</div>
          <div class="hint">{{ job.finishedTables }} / {{ job.totalTables }}</div>
        </div>
        <div class="progress">
          <div :style="{ width: percent + '%', background: barColor }">{{ percent }}%</div>
        </div>
        <table class="mt-3">
          <thead>
            <tr>
              <th>数据库</th>
              <th>表名</th>
              <th>状态</th>
              <th>行数</th>
              <th>耗时</th>
              <th>消息</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in job.results" :key="row.databaseName + '.' + row.tableName">
              <td>{{ row.databaseName }}</td>
              <td>{{ row.tableName }}</td>
              <td :class="row.success ? 'status ok' : 'status bad'">{{ row.success ? '✓ 成功' : '✗ 失败' }}</td>
              <td>{{ row.rowsCopied }}</td>
              <td>{{ row.timeMs > 0 ? row.timeMs + 'ms' : '-' }}</td>
              <td>{{ row.message }}</td>
            </tr>
            <tr v-for="row in job.runningTables" :key="'r-' + row.databaseName + '.' + row.tableName">
              <td>{{ row.databaseName }}</td>
              <td>{{ row.tableName }}</td>
              <td>同步中...</td>
              <td>{{ row.rowsCopied }}</td>
              <td>-</td>
              <td>{{ job.status === 'paused' ? '已暂停' : '进行中' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <div v-if="modalOpen" class="modal-mask" @click="modalOpen = false">
      <form class="modal" @click.stop @submit.prevent="confirmSave">
        <h3>保存常用账号</h3>
        <label class="field">
          账号名称
          <input v-model="accountName" autofocus>
        </label>
        <p class="hint">将保存当前卡片里的主机、端口、用户名和密码。</p>
        <div class="inline" style="justify-content:flex-end;margin-top:16px">
          <button class="btn-ghost" type="button" @click="modalOpen = false">取消</button>
          <button class="btn-brand" type="submit">保存</button>
        </div>
      </form>
    </div>
  </div>
</template>

<script setup lang="ts">
import ConnectionFields from "./components/ConnectionFields.vue";

type DbConfig = { host: string; port: number; username: string; password: string };
type DbAccount = DbConfig & { id: string; name: string };
type TableInfo = { tableName: string; rowCount: number };
type SyncJob = {
  id: string;
  status: "running" | "paused" | "success" | "failed" | "stopped";
  message: string;
  totalTables: number;
  finishedTables: number;
  runningTables: { databaseName: string; tableName: string; rowsCopied: number }[];
  results: { databaseName: string; tableName: string; success: boolean; rowsCopied: number; timeMs: number; message: string }[];
};

const steps = [
  { value: 1, label: "配置连接" },
  { value: 2, label: "选择数据库" },
  { value: 3, label: "选择表" },
  { value: 4, label: "执行同步" },
];

const accounts = ref<DbAccount[]>([]);
const source = ref<DbConfig>({ host: "192.168.124.200", port: 3306, username: "root", password: "" });
const target = ref<DbConfig>({ host: "127.0.0.1", port: 3306, username: "root", password: "" });
const sourceAccountId = ref("");
const targetAccountId = ref("");
const sourceStatus = ref("");
const targetStatus = ref("");
const step = ref(1);
const databases = ref<string[]>([]);
const selectedDbs = ref<string[]>([]);
const dbTables = ref<Record<string, TableInfo[]>>({});
const selectedTables = ref<Record<string, string[]>>({});
const tableHint = ref("还没有表列表");
const parallelism = ref(1);
const batchSize = ref(1000);
const job = ref<SyncJob | null>(null);
const jobId = ref("");
const syncing = ref(false);
const modalOpen = ref(false);
const modalSide = ref<"source" | "target">("source");
const accountName = ref("");

const selectedTableCount = computed(() =>
  Object.values(selectedTables.value).reduce((sum, tables) => sum + tables.length, 0)
);
const percent = computed(() =>
  job.value && job.value.totalTables ? Math.round((job.value.finishedTables * 100) / job.value.totalTables) : 0
);
const barColor = computed(() => {
  const status = job.value?.status;
  if (status === "paused") return "#f59e0b";
  if (status === "success") return "#10b981";
  if (status === "failed") return "#ef4444";
  if (status === "stopped") return "#64748b";
  return "#00dc82";
});

function statusClass(text: string) {
  if (text.includes("成功")) return "ok";
  if (text.includes("失败") || text.startsWith("✗")) return "bad";
  return "";
}

const { data: accountRes } = await useFetch<{ success: boolean; data: DbAccount[] }>("/api/accounts");
if (accountRes.value?.success) {
  accounts.value = accountRes.value.data || [];
}

async function loadAccounts() {
  const res = await $fetch<{ success: boolean; data: DbAccount[] }>("/api/accounts");
  if (res.success) accounts.value = res.data || [];
}

function applyAccount(side: "source" | "target", id: string) {
  const account = accounts.value.find((item) => item.id === id);
  if (!account) return;
  const next = { host: account.host, port: account.port, username: account.username, password: account.password || "" };
  if (side === "source") source.value = next;
  else target.value = next;
}

watch(sourceAccountId, (id) => applyAccount("source", id));
watch(targetAccountId, (id) => applyAccount("target", id));

function openSave(side: "source" | "target") {
  const config = side === "source" ? source.value : target.value;
  if (!config.host || !config.username) {
    alert("请先填写主机地址和用户名");
    return;
  }
  const existingId = side === "source" ? sourceAccountId.value : targetAccountId.value;
  const existing = accounts.value.find((item) => item.id === existingId);
  modalSide.value = side;
  accountName.value = existing ? existing.name : `${config.username}@${config.host}:${config.port}`;
  modalOpen.value = true;
}

async function confirmSave() {
  const name = accountName.value.trim();
  if (!name) {
    alert("账号名称不能为空");
    return;
  }
  const config = modalSide.value === "source" ? source.value : target.value;
  const existingId = modalSide.value === "source" ? sourceAccountId.value : targetAccountId.value;
  const res = await $fetch<{ success: boolean; message?: string; data?: DbAccount }>("/api/accounts", {
    method: "POST",
    body: { id: existingId || null, name, ...config },
  });
  if (!res.success || !res.data) {
    alert(res.message || "保存失败");
    return;
  }
  modalOpen.value = false;
  await loadAccounts();
  if (modalSide.value === "source") sourceAccountId.value = res.data.id;
  else targetAccountId.value = res.data.id;
}

async function deleteAccount(side: "source" | "target") {
  const id = side === "source" ? sourceAccountId.value : targetAccountId.value;
  const account = accounts.value.find((item) => item.id === id);
  if (!id) {
    alert("请先选择要删除的常用账号");
    return;
  }
  if (!confirm(`确认删除常用账号「${account ? account.name : id}」？`)) return;
  const res = await $fetch<{ success: boolean; message?: string }>(`/api/accounts/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (!res.success) {
    alert(res.message || "删除失败");
    return;
  }
  if (side === "source") sourceAccountId.value = "";
  else targetAccountId.value = "";
  await loadAccounts();
}

async function testConnection(side: "source" | "target") {
  const config = side === "source" ? source.value : target.value;
  if (side === "source") sourceStatus.value = "测试中...";
  else targetStatus.value = "测试中...";
  const res = await $fetch<{ success: boolean; message?: string }>("/api/test-connection", {
    method: "POST",
    body: config,
  });
  if (!res.success) {
    const text = `✗ ${res.message || "连接失败"}`;
    if (side === "source") sourceStatus.value = text;
    else targetStatus.value = text;
    return;
  }
  if (side === "source") {
    sourceStatus.value = "✓ 连接成功";
    step.value = 2;
    const dbs = await $fetch<{ success: boolean; data: string[] }>("/api/databases", {
      method: "POST",
      body: config,
    });
    if (dbs.success) databases.value = dbs.data || [];
  } else {
    targetStatus.value = "✓ 连接成功";
  }
}

async function loadTables() {
  if (!selectedDbs.value.length) {
    alert("请至少选择一个数据库");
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
    return;
  }
  dbTables.value = res.data;
  const next: Record<string, string[]> = {};
  Object.entries(res.data).forEach(([db, tables]) => {
    next[db] = tables.map((item) => item.tableName);
  });
  selectedTables.value = next;
  tableHint.value = "";
}

function isDbAllChecked(db: string) {
  const tables = dbTables.value[db] || [];
  return tables.length > 0 && (selectedTables.value[db] || []).length === tables.length;
}

function toggleDbGroup(db: string, checked: boolean) {
  selectedTables.value[db] = checked ? (dbTables.value[db] || []).map((item) => item.tableName) : [];
}

function selectAllTables() {
  const next: Record<string, string[]> = {};
  Object.entries(dbTables.value).forEach(([db, tables]) => {
    next[db] = tables.map((item) => item.tableName);
  });
  selectedTables.value = next;
}

function clearTables() {
  selectedTables.value = Object.fromEntries(Object.keys(dbTables.value).map((db) => [db, []]));
}

async function startSync() {
  const dbTableMap = Object.fromEntries(Object.entries(selectedTables.value).filter(([, tables]) => tables.length));
  const dbCount = Object.keys(dbTableMap).length;
  if (!selectedTableCount.value) {
    alert("请至少选择一个表");
    return;
  }
  if (
    !confirm(
      `确认将 ${dbCount} 个数据库中的 ${selectedTableCount.value} 张表同步到目标服务器吗？\n并行 ${parallelism.value} 张表，每批 ${batchSize.value} 行。\n目标库不存在将自动创建，目标表将被删除并重建！`
    )
  ) {
    return;
  }
  step.value = 4;
  syncing.value = true;
  job.value = {
    id: "",
    status: "running",
    message: "正在启动同步任务...",
    totalTables: selectedTableCount.value,
    finishedTables: 0,
    runningTables: [],
    results: [],
  };
  const res = await $fetch<{ success: boolean; message?: string; jobId?: string; data?: SyncJob }>("/api/sync", {
    method: "POST",
    body: {
      sourceConfig: source.value,
      targetConfig: target.value,
      dbTableMap,
      parallelism: parallelism.value,
      batchSize: batchSize.value,
    },
  });
  if (!res.success) {
    syncing.value = false;
    alert(res.message || "启动同步失败");
    return;
  }
  jobId.value = res.jobId || "";
  if (res.data) job.value = res.data;
}

async function poll() {
  if (!jobId.value || !syncing.value) return;
  const res = await $fetch<{ success: boolean; data?: SyncJob }>(`/api/sync/${encodeURIComponent(jobId.value)}`);
  if (!res.success || !res.data) return;
  job.value = res.data;
  if (["success", "failed", "stopped"].includes(res.data.status)) {
    syncing.value = false;
    if (res.data.status === "failed") alert(res.data.message || "同步失败");
  }
}

async function control(action: "pause" | "resume" | "stop") {
  if (!jobId.value) return;
  if (action === "stop" && !confirm("确认停止同步？当前表会在本批提交后中断，目标表可能不完整，剩余表将取消。")) {
    return;
  }
  const res = await $fetch<{ success: boolean; message?: string; data?: SyncJob }>(
    `/api/sync/${encodeURIComponent(jobId.value)}/${action}`,
    { method: "POST" }
  );
  if (!res.success || !res.data) {
    alert(res.message || "操作失败");
    return;
  }
  job.value = res.data;
}

onMounted(loadAccounts);
let timer: ReturnType<typeof setInterval> | null = null;
watch([jobId, syncing], () => {
  if (timer) clearInterval(timer);
  if (jobId.value && syncing.value) {
    poll();
    timer = setInterval(poll, 800);
  }
});
onUnmounted(() => {
  if (timer) clearInterval(timer);
});
</script>
