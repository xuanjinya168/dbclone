<template>
  <div class="space-y-3">
    <!-- Step 2A：选择数据库 -->
    <UCard>
      <template #header>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-2">
            <strong class="text-highlighted">1. 选择源数据库</strong>
            <UBadge v-if="databases.length" color="neutral" variant="subtle" size="xs" class="tabular-nums">
              已选 {{ selectedDbs.length }} / {{ databases.length }} 个库
            </UBadge>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <UInput
              v-if="databases.length > 6"
              v-model="dbSearch"
              icon="i-lucide-search"
              placeholder="筛选库名…"
              size="sm"
              class="w-44"
              :disabled="disabled"
            />
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              :disabled="disabled || !filteredDatabases.length"
              @click="selectAllDbs"
            >
              全选库
            </UButton>
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              :disabled="disabled || !selectedDbs.length"
              @click="$emit('update:selectedDbs', [])"
            >
              清空
            </UButton>
            <UButton
              color="primary"
              size="sm"
              icon="i-lucide-table-properties"
              :loading="loadingTables"
              :disabled="disabled || !selectedDbs.length || loadingTables"
              @click="$emit('load-tables')"
            >
              加载表列表
            </UButton>
          </div>
        </div>
      </template>

      <UAlert
        v-if="!databases.length"
        color="neutral"
        variant="subtle"
        icon="i-lucide-database"
        title="还没有数据库列表"
        description="先点击上方「源数据库 → 测试连接并加载库」，连通后会自动列出业务数据库（系统库已过滤）。"
      />
      <UAlert
        v-else-if="!filteredDatabases.length"
        color="neutral"
        variant="subtle"
        icon="i-lucide-search-x"
        title="没有匹配的数据库"
        description="尝试清空或缩短筛选关键词。"
      />
      <div v-else class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-2">
        <button
          v-for="db in filteredDatabases"
          :key="db"
          type="button"
          :disabled="disabled"
          class="flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors disabled:opacity-60"
          :class="
            selectedDbs.includes(db)
              ? 'border-info bg-info/10 text-highlighted font-medium'
              : 'border-default bg-elevated hover:bg-muted/60 text-default'
          "
          @click="toggleDb(db)"
        >
          <UIcon
            :name="selectedDbs.includes(db) ? 'i-lucide-check-square' : 'i-lucide-square'"
            class="size-4 shrink-0"
            :class="selectedDbs.includes(db) ? 'text-info' : 'text-muted'"
          />
          <span class="truncate font-mono text-xs" :title="db">{{ db }}</span>
        </button>
      </div>
    </UCard>

    <!-- Step 2B：选择要覆盖克隆的表（工具栏专注搜索、排序与勾选，不再混排高危执行按钮 UX-16） -->
    <UCard>
      <template #header>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex flex-wrap items-center gap-2">
            <strong class="text-highlighted">2. 选择要覆盖克隆的表</strong>
            <UBadge v-if="totalLoadedTables" color="info" variant="subtle" size="xs" class="tabular-nums">
              已选 {{ selectedTableCount }} / {{ totalLoadedTables }} 张表
            </UBadge>
            <UBadge v-if="selectedEstimatedRows > 0" color="neutral" variant="subtle" size="xs" class="tabular-nums">
              预估 {{ formatRowsCompact(selectedEstimatedRows) }}
            </UBadge>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <UInput
              v-model="tableSearch"
              icon="i-lucide-search"
              placeholder="搜索表名或表注释…"
              size="sm"
              class="w-52"
              :disabled="disabled || !totalLoadedTables"
            >
              <template v-if="tableSearch" #trailing>
                <UButton
                  color="neutral"
                  variant="link"
                  size="xs"
                  icon="i-lucide-x"
                  aria-label="清空搜索"
                  @click="tableSearch = ''"
                />
              </template>
            </UInput>

            <USelect
              v-model="sortBy"
              :items="sortItems"
              value-key="value"
              size="sm"
              class="w-36"
              :disabled="disabled || !totalLoadedTables"
            />

            <UButton
              :color="onlySelected ? 'info' : 'neutral'"
              :variant="onlySelected ? 'soft' : 'outline'"
              size="sm"
              :disabled="disabled || !totalLoadedTables"
              @click="onlySelected = !onlySelected"
            >
              仅看已选
            </UButton>

            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              :disabled="disabled || !totalLoadedTables"
              @click="expandAllDbs"
            >
              展开
            </UButton>
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              :disabled="disabled || !totalLoadedTables"
              @click="collapseAllDbs"
            >
              收起
            </UButton>
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              :disabled="disabled || !visibleTableTotal"
              @click="selectVisibleTables"
            >
              全选可见
            </UButton>
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              :disabled="disabled || !selectedTableCount"
              @click="clearAllTables"
            >
              清空已选
            </UButton>
          </div>
        </div>
      </template>

      <UAlert
        v-if="largeSelectedCount > 0 && cloneMode === 'full'"
        color="warning"
        variant="subtle"
        icon="i-lucide-alert-triangle"
        :title="`已勾选 ${largeSelectedCount} 张大表（单表 ≥ 10 万行，合计预估 ${formatRowsCompact(selectedEstimatedRows)}）`"
        description="当前实现会把单表全量读入服务端内存后再分批写入；大表建议降低并行度（1–2 张表）或仅重建表结构，避免内存峰值过高。"
        class="mb-4"
      />

      <UAlert
        v-if="!Object.keys(dbTables).length"
        color="neutral"
        variant="subtle"
        icon="i-lucide-table"
        :title="tableHint || '还没有表列表'"
        description="勾选上方的源数据库后，点击「加载表列表」。为防止误删，加载多张表时默认不自动勾选。"
      />

      <UAlert
        v-else-if="visibleTableTotal === 0"
        color="neutral"
        variant="subtle"
        icon="i-lucide-filter-x"
        title="当前筛选条件下没有匹配的表"
        description="尝试调整搜索词或关闭「仅看已选」。"
      />

      <div v-else class="space-y-5">
        <div
          v-for="group in visibleGroups"
          :key="group.db"
          class="border-s-2 border-info/60 ps-3"
        >
          <div class="flex flex-wrap items-center justify-between gap-2 mb-2.5">
            <div class="flex items-center gap-2 min-w-0">
              <UCheckbox
                :model-value="groupCheckboxState(group.db)"
                :disabled="disabled"
                @update:model-value="toggleDbGroup(group.db, $event === true)"
              />
              <button
                type="button"
                class="flex items-center gap-1.5 min-w-0 text-left"
                @click="toggleDbCollapse(group.db)"
              >
                <UIcon
                  :name="collapsedDbs[group.db] ? 'i-lucide-chevron-right' : 'i-lucide-chevron-down'"
                  class="size-4 text-muted shrink-0"
                />
                <span class="font-semibold font-mono text-highlighted">{{ group.db }}</span>
                <span class="text-xs text-muted tabular-nums">
                  (已选 {{ (selectedTables[group.db] || []).length }} / {{ (dbTables[group.db] || []).length }} 张表
                  <template v-if="group.tables.length !== (dbTables[group.db] || []).length">
                    · 当前显示 {{ group.tables.length }} 张
                  </template>)
                </span>
              </button>
            </div>
            <span v-if="dbSelectedRows(group.db) > 0" class="text-xs text-muted tabular-nums">
              已选约 {{ formatRowsCompact(dbSelectedRows(group.db)) }}
            </span>
          </div>

          <div
            v-show="!collapsedDbs[group.db]"
            class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2"
          >
            <button
              v-for="table in group.tables"
              :key="table.tableName"
              type="button"
              :disabled="disabled"
              class="flex flex-col gap-1 rounded-lg border px-3 py-2 text-left transition-colors disabled:opacity-60"
              :class="
                isTableSelected(group.db, table.tableName)
                  ? 'border-info bg-info/10'
                  : 'border-default bg-elevated hover:bg-muted/60'
              "
              @click="toggleTable(group.db, table.tableName)"
            >
              <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-2 min-w-0">
                  <UIcon
                    :name="isTableSelected(group.db, table.tableName) ? 'i-lucide-check-square' : 'i-lucide-square'"
                    class="size-4 shrink-0"
                    :class="isTableSelected(group.db, table.tableName) ? 'text-info' : 'text-muted'"
                  />
                  <span
                    class="font-mono text-xs font-medium text-highlighted truncate"
                    :title="table.tableName"
                  >
                    {{ table.tableName }}
                  </span>
                </div>
                <div class="flex items-center gap-1 shrink-0">
                  <UBadge
                    v-if="table.rowCount >= LARGE_TABLE_ROWS"
                    color="warning"
                    variant="subtle"
                    size="xs"
                  >
                    大表
                  </UBadge>
                  <span
                    class="text-[11px] font-mono tabular-nums"
                    :class="table.rowCount >= LARGE_TABLE_ROWS ? 'text-warning font-medium' : 'text-muted'"
                  >
                    {{ formatRowsCompact(table.rowCount) }}
                  </span>
                </div>
              </div>

              <div v-if="table.engine || table.comment" class="flex items-center gap-1.5 ps-6 text-[11px] text-muted min-w-0">
                <span
                  v-if="table.engine"
                  class="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted"
                >
                  {{ table.engine }}
                </span>
                <span v-if="table.comment" class="truncate" :title="table.comment">
                  {{ table.comment }}
                </span>
              </div>
            </button>
          </div>
        </div>
      </div>
    </UCard>
  </div>
</template>

<script setup lang="ts">
/**
 * 选库与选表工作区（UX-12 & UX-16）：
 * - 支持库名/表名/表注释搜索、按行数排序、仅看已选；
 * - 展示后端已返回的 engine 与 comment；
 * - 修复 Nuxt UI v4 UCheckbox 三态（model-value="indeterminate"）；
 * - 对 ≥ 10 万行大表给与清晰体量预警。
 */
import type { CloneMode, TableInfo } from "~/types/db";
import { formatRowsCompact, LARGE_TABLE_ROWS } from "~/utils/format";

type SortMode = "name_asc" | "rows_desc" | "rows_asc";

const props = defineProps<{
  databases: string[];
  selectedDbs: string[];
  dbTables: Record<string, TableInfo[]>;
  selectedTables: Record<string, string[]>;
  loadingTables: boolean;
  tableHint: string;
  cloneMode: CloneMode;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  "update:selectedDbs": [value: string[]];
  "update:selectedTables": [value: Record<string, string[]>];
  "load-tables": [];
}>();

const dbSearch = ref("");
const tableSearch = ref("");
const sortBy = ref<SortMode>("name_asc");
const onlySelected = ref(false);
const collapsedDbs = ref<Record<string, boolean>>({});

const sortItems = [
  { label: "按表名 A→Z", value: "name_asc" },
  { label: "按行数由大到小", value: "rows_desc" },
  { label: "按行数由小到大", value: "rows_asc" },
];

const filteredDatabases = computed(() => {
  const q = dbSearch.value.trim().toLowerCase();
  if (!q) return props.databases;
  return props.databases.filter((db) => db.toLowerCase().includes(q));
});

const totalLoadedTables = computed(() =>
  Object.values(props.dbTables).reduce((sum, list) => sum + list.length, 0)
);

const selectedTableCount = computed(() =>
  Object.values(props.selectedTables).reduce((sum, list) => sum + list.length, 0)
);

const tableIndex = computed(() => {
  const map = new Map<string, TableInfo>();
  for (const [db, list] of Object.entries(props.dbTables)) {
    for (const item of list) {
      map.set(`${db}.${item.tableName}`, item);
    }
  }
  return map;
});

const selectedEstimatedRows = computed(() => {
  let sum = 0;
  for (const [db, names] of Object.entries(props.selectedTables)) {
    for (const name of names) {
      sum += tableIndex.value.get(`${db}.${name}`)?.rowCount || 0;
    }
  }
  return sum;
});

const largeSelectedCount = computed(() => {
  let count = 0;
  for (const [db, names] of Object.entries(props.selectedTables)) {
    for (const name of names) {
      if ((tableIndex.value.get(`${db}.${name}`)?.rowCount || 0) >= LARGE_TABLE_ROWS) {
        count += 1;
      }
    }
  }
  return count;
});

const visibleGroups = computed(() => {
  const q = tableSearch.value.trim().toLowerCase();
  const out: { db: string; tables: TableInfo[] }[] = [];
  for (const [db, rawTables] of Object.entries(props.dbTables)) {
    const selSet = new Set(props.selectedTables[db] || []);
    let tables = rawTables.filter((t) => {
      if (onlySelected.value && !selSet.has(t.tableName)) return false;
      if (!q) return true;
      return (
        t.tableName.toLowerCase().includes(q) ||
        (t.comment || "").toLowerCase().includes(q) ||
        db.toLowerCase().includes(q)
      );
    });
    if (sortBy.value === "rows_desc") {
      tables = [...tables].sort((a, b) => b.rowCount - a.rowCount || a.tableName.localeCompare(b.tableName));
    } else if (sortBy.value === "rows_asc") {
      tables = [...tables].sort((a, b) => a.rowCount - b.rowCount || a.tableName.localeCompare(b.tableName));
    } else {
      tables = [...tables].sort((a, b) => a.tableName.localeCompare(b.tableName));
    }
    if (tables.length > 0 || (!q && !onlySelected.value)) {
      out.push({ db, tables });
    }
  }
  return out;
});

const visibleTableTotal = computed(() =>
  visibleGroups.value.reduce((sum, g) => sum + g.tables.length, 0)
);

function toggleDb(db: string) {
  const next = props.selectedDbs.includes(db)
    ? props.selectedDbs.filter((item) => item !== db)
    : [...props.selectedDbs, db];
  emit("update:selectedDbs", next);
}

function selectAllDbs() {
  const merged = Array.from(new Set([...props.selectedDbs, ...filteredDatabases.value]));
  emit("update:selectedDbs", merged);
}

function isTableSelected(db: string, tableName: string): boolean {
  return (props.selectedTables[db] || []).includes(tableName);
}

function toggleTable(db: string, tableName: string) {
  const current = props.selectedTables[db] || [];
  const nextList = current.includes(tableName)
    ? current.filter((n) => n !== tableName)
    : [...current, tableName];
  emit("update:selectedTables", { ...props.selectedTables, [db]: nextList });
}

function groupCheckboxState(db: string): boolean | "indeterminate" {
  const all = props.dbTables[db] || [];
  const sel = (props.selectedTables[db] || []).length;
  if (!all.length || sel === 0) return false;
  if (sel === all.length) return true;
  return "indeterminate";
}

function toggleDbGroup(db: string, checked: boolean) {
  const next = checked ? (props.dbTables[db] || []).map((t) => t.tableName) : [];
  emit("update:selectedTables", { ...props.selectedTables, [db]: next });
}

function dbSelectedRows(db: string): number {
  let sum = 0;
  for (const name of props.selectedTables[db] || []) {
    sum += tableIndex.value.get(`${db}.${name}`)?.rowCount || 0;
  }
  return sum;
}

function toggleDbCollapse(db: string) {
  collapsedDbs.value = { ...collapsedDbs.value, [db]: !collapsedDbs.value[db] };
}

function expandAllDbs() {
  collapsedDbs.value = {};
}

function collapseAllDbs() {
  collapsedDbs.value = Object.fromEntries(Object.keys(props.dbTables).map((db) => [db, true]));
}

function selectVisibleTables() {
  const next: Record<string, string[]> = { ...props.selectedTables };
  for (const group of visibleGroups.value) {
    const merged = new Set(next[group.db] || []);
    for (const t of group.tables) merged.add(t.tableName);
    next[group.db] = Array.from(merged);
  }
  emit("update:selectedTables", next);
}

function clearAllTables() {
  const next = Object.fromEntries(Object.keys(props.dbTables).map((db) => [db, []]));
  emit("update:selectedTables", next);
}

watch(
  () => props.dbTables,
  () => {
    collapsedDbs.value = {};
    onlySelected.value = false;
  }
);
</script>
