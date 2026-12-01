/**
 * 连接配置、账号联动、选库选表与异步防串台工作区状态机。
 * 将原 app.vue 中的 500+ 行连接与选表编排逻辑独立成单一职责 composable。
 */
import type { Ref } from "vue";
import type {
  AccountEnv,
  ConnStatus,
  DbAccount,
  DbConfig,
  DbEngine,
  Side,
  TableInfo,
  ToastColor,
} from "~/types/db";
import { defaultPortOf, isSameEndpoint, normalizeHost } from "#shared/utils/endpoint";
import { extractErrorMessage } from "~/utils/format";

type WorkspaceDeps = {
  accounts: Ref<DbAccount[]>;
  loadAccounts: () => Promise<void>;
  syncing: Ref<boolean>;
  showToast: (title: string, color?: ToastColor, description?: string) => void;
  askConfirm: (
    title: string,
    description: string,
    color?: "primary" | "error",
    okLabel?: string
  ) => Promise<boolean>;
};

export function useCloneWorkspace(deps: WorkspaceDeps) {
  const { accounts, loadAccounts, syncing, showToast, askConfirm } = deps;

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

  // 保存常用账号弹窗状态
  const saveModalOpen = ref(false);
  const saveModalSide = ref<Side>("source");
  const saveDefaultName = ref("");
  const saveDefaultEnv = ref<AccountEnv>("local");

  // 异步请求序号：防止慢请求后发先至覆盖最新状态
  const connSeq: Record<Side, number> = { source: 0, target: 0 };
  let tablesSeq = 0;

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

  function clearDownstreamScope() {
    tablesSeq += 1;
    loadingTables.value = false;
    databases.value = [];
    selectedDbs.value = [];
    dbTables.value = {};
    selectedTables.value = {};
    tableHint.value = "还没有表列表";
  }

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
    saveDefaultEnv.value = existing?.env || (normalizeHost(cfg.host) === "<loopback>" ? "local" : "test");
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
      if (sourceAccountId.value === id) sourceAccountId.value = "";
      if (targetAccountId.value === id) targetAccountId.value = "";
      await loadAccounts();
      showToast("常用账号已删除", "success");
    } catch (err) {
      showToast("删除失败", "error", extractErrorMessage(err));
    }
  }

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

  return {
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
  };
}
