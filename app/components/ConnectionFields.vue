<template>
  <div class="space-y-3">
    <UFormField label="引擎">
      <USelect
        :model-value="config.engine || 'mysql'"
        :items="engineItems"
        class="w-full"
        @update:model-value="onEngine"
      />
    </UFormField>
    <UFormField label="常用账号">
      <div class="flex gap-2">
        <USelect
          :model-value="accountId || undefined"
          :items="accountItems"
          placeholder="选择已保存账号"
          value-key="value"
          class="flex-1"
          @update:model-value="onAccountChange"
        />
        <UButton color="neutral" variant="outline" @click="$emit('save')">保存</UButton>
        <UButton color="neutral" variant="outline" @click="$emit('delete')">删除</UButton>
      </div>
    </UFormField>
    <div class="grid grid-cols-3 gap-3">
      <UFormField label="主机" class="col-span-2">
        <UInput :model-value="config.host" class="w-full" @update:model-value="patch({ host: String($event ?? '') })" />
      </UFormField>
      <UFormField label="端口">
        <UInput
          type="number"
          :model-value="config.port"
          class="w-full"
          @update:model-value="patch({ port: Number($event) })"
        />
      </UFormField>
    </div>
    <div class="grid grid-cols-2 gap-3">
      <UFormField label="用户名">
        <UInput :model-value="config.username" class="w-full" @update:model-value="patch({ username: String($event ?? '') })" />
      </UFormField>
      <UFormField label="密码">
        <UInput
          type="password"
          :model-value="config.password"
          class="w-full"
          @update:model-value="patch({ password: String($event ?? '') })"
        />
      </UFormField>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 连接表单（账号下拉 + 主机/端口/用户名/密码）。
 * 自己不存业务状态，通过 v-model:config / v-model:account-id 把改动抛给父组件。
 */
import type { DbAccount, DbConfig, DbEngine } from "~/types/db";

const props = defineProps<{
  config: DbConfig;
  accountId: string;
  accounts: DbAccount[];
}>();

const emit = defineEmits<{
  "update:config": [value: DbConfig];
  "update:accountId": [value: string];
  save: [];
  delete: [];
}>();

const accountItems = computed(() =>
  props.accounts.map((account) => ({
    label: `${account.name}（${account.engine === "clickhouse" ? "ClickHouse" : "MySQL"}）`,
    value: account.id,
  }))
);

const engineItems = [
  { label: "MySQL", value: "mysql" },
  { label: "ClickHouse", value: "clickhouse" },
];

function onEngine(engine: string | undefined) {
  const next = engine === "clickhouse" ? "clickhouse" : "mysql";
  let port = props.config.port;
  if (next === "clickhouse" && (port === 3306 || !port)) port = 8123;
  if (next === "mysql" && (port === 8123 || !port)) port = 3306;
  patch({ engine: next as DbEngine, port });
}

// 每次只改一个字段，但必须整份 config 抛出去，父组件的 v-model 才能更新
function patch(partial: Partial<DbConfig>) {
  emit("update:config", { ...props.config, ...partial });
}

function onAccountChange(id: string | undefined) {
  emit("update:accountId", id || "");
}
</script>
