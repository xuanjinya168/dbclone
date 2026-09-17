<template>
  <div>
    <label class="field">
      常用账号
      <div class="inline">
        <select :value="accountId" @change="onAccountChange(($event.target as HTMLInputElement).value)">
          <option value="">选择已保存账号</option>
          <option v-for="account in accounts" :key="account.id" :value="account.id">{{ account.name }}</option>
        </select>
        <button class="btn-ghost" type="button" @click="$emit('save')">保存</button>
        <button class="btn-ghost" type="button" @click="$emit('delete')">删除</button>
      </div>
    </label>
    <div class="row">
      <label class="field">
        主机
        <input :value="config.host" @input="patch({ host: ($event.target as HTMLInputElement).value })">
      </label>
      <label class="field">
        端口
        <input type="number" :value="config.port" @input="patch({ port: Number(($event.target as HTMLInputElement).value) })">
      </label>
    </div>
    <div class="row-2">
      <label class="field">
        用户名
        <input :value="config.username" @input="patch({ username: ($event.target as HTMLInputElement).value })">
      </label>
      <label class="field">
        密码
        <input type="password" :value="config.password" @input="patch({ password: ($event.target as HTMLInputElement).value })">
      </label>
    </div>
  </div>
</template>

<script setup lang="ts">
type DbConfig = { host: string; port: number; username: string; password: string };
type DbAccount = DbConfig & { id: string; name: string };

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

function patch(partial: Partial<DbConfig>) {
  emit("update:config", { ...props.config, ...partial });
}

function onAccountChange(id: string) {
  emit("update:accountId", id);
}
</script>
