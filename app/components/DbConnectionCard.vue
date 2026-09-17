<template>
  <UCard>
    <template #header>
      <div class="flex items-center gap-2 font-semibold">
        <UIcon :name="icon" class="size-5 text-primary" />
        {{ title }}
      </div>
    </template>
    <ConnectionFields
      :config="config"
      :account-id="accountId"
      :accounts="accounts"
      @update:config="$emit('update:config', $event)"
      @update:account-id="$emit('update:accountId', $event)"
      @save="$emit('save')"
      @delete="$emit('delete')"
    />
    <div class="flex items-center gap-3 mt-4">
      <UButton :color="testColor" :loading="status === '测试中...'" @click="$emit('test')">测试连接</UButton>
      <UBadge v-if="status" :color="statusColor(status)" variant="subtle">{{ status }}</UBadge>
    </div>
    <p v-if="hint" class="text-xs text-muted mt-3">{{ hint }}</p>
  </UCard>
</template>

<script setup lang="ts">
/**
 * 源库 / 目标库共用的一张卡片：标题 + 连接表单 + 测试连接。
 * 页面上两张卡只是 title / icon / 按钮颜色不同，所以抽出来避免复制粘贴。
 */
import type { DbAccount, DbConfig } from "~/types/db";

withDefaults(
  defineProps<{
    title: string;
    icon: string;
    config: DbConfig;
    accountId: string;
    accounts: DbAccount[];
    status: string;
    hint?: string;
    testColor?: "primary" | "success";
  }>(),
  { testColor: "primary" }
);

defineEmits<{
  "update:config": [value: DbConfig];
  "update:accountId": [value: string];
  save: [];
  delete: [];
  test: [];
}>();

function statusColor(text: string) {
  if (text.includes("成功")) return "success";
  if (text.includes("失败") || text.startsWith("✗")) return "error";
  return "neutral";
}
</script>
