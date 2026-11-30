<template>
  <UCard :class="cardBorderClass" class="transition-colors">
    <template #header>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2 font-semibold text-highlighted">
          <UIcon :name="side === 'source' ? 'i-lucide-database' : 'i-lucide-hard-drive-upload'" class="size-5" :class="sideIconClass" />
          <span>{{ side === "source" ? "源数据库" : "目标数据库" }}</span>
          <UBadge :color="side === 'source' ? 'info' : 'error'" variant="subtle" size="xs">
            {{ side === "source" ? "只读来源 · READ" : "覆盖目标 · DROP & WRITE" }}
          </UBadge>
        </div>
        <UBadge v-if="envBadge" :color="envBadge.color" variant="soft" size="xs">
          {{ envBadge.label }}环境
        </UBadge>
      </div>
    </template>

    <UAlert
      v-if="side === 'target' && selectedAccount?.env === 'prod'"
      color="error"
      variant="soft"
      icon="i-lucide-shield-alert"
      title="高危：当前目标账号标记为「生产环境」"
      description="覆盖克隆会先 DROP 删除目标同名表。如非预期，请立即切换为本地或测试账号。"
      class="mb-3"
    />

    <ConnectionFields
      :config="config"
      :account-id="accountId"
      :accounts="accounts"
      :dirty="dirty"
      :disabled="disabled"
      @update:config="$emit('update:config', $event)"
      @update:account-id="$emit('update:accountId', $event)"
      @save="$emit('save')"
      @delete="$emit('delete')"
    />

    <div class="flex flex-wrap items-center gap-3 mt-4">
      <UButton
        :color="side === 'source' && status.state !== 'ok' ? 'primary' : 'neutral'"
        :variant="side === 'source' && status.state !== 'ok' ? 'solid' : 'outline'"
        icon="i-lucide-plug-zap"
        :loading="status.state === 'testing'"
        :disabled="disabled || !config.host.trim() || !config.username.trim()"
        @click="$emit('test')"
      >
        {{ side === "source" ? "测试连接并加载库" : "测试目标连接" }}
      </UButton>

      <UBadge v-if="status.state === 'ok'" color="success" variant="subtle" icon="i-lucide-check-circle-2">
        {{ status.message || "连接成功" }}
      </UBadge>
      <UBadge v-else-if="status.state === 'stale'" color="warning" variant="subtle" icon="i-lucide-alert-circle">
        {{ status.message || "配置已改，请重新测试" }}
      </UBadge>
      <UBadge v-else-if="status.state === 'testing'" color="info" variant="subtle">
        测试连接中…
      </UBadge>
      <span v-else-if="status.state === 'idle'" class="text-xs text-muted">尚未测试连通性</span>
    </div>

    <UAlert
      v-if="status.state === 'error'"
      color="error"
      variant="subtle"
      icon="i-lucide-x-circle"
      title="连接失败"
      :description="status.message"
      class="mt-3"
    />

    <p v-if="hint" class="text-xs text-muted mt-3 leading-relaxed">{{ hint }}</p>
  </UCard>
</template>

<script setup lang="ts">
/**
 * 源库 / 目标库卡片：
 * UX-14 / UX-17：通过角色徽章与边框色彻底区隔「只读来源」与「覆盖写入目标」；
 *               且测试成功用 success 绿，推进 CTA 用 primary 陶土橙，不再撞色。
 * UX-10：错误状态用 Alert 完整呈现底层归类原因，不再塞进窄 Badge 截断。
 */
import type { ConnStatus, DbAccount, DbConfig, Side } from "~/types/db";
import { ENV_META } from "~/utils/format";

const props = defineProps<{
  side: Side;
  config: DbConfig;
  accountId: string;
  accounts: DbAccount[];
  status: ConnStatus;
  dirty: boolean;
  hint?: string;
  disabled?: boolean;
}>();

defineEmits<{
  "update:config": [value: DbConfig];
  "update:accountId": [value: string];
  save: [];
  delete: [];
  test: [];
}>();

const selectedAccount = computed(() => props.accounts.find((a) => a.id === props.accountId) || null);

const envBadge = computed(() => {
  const env = selectedAccount.value?.env;
  return env ? ENV_META[env] : null;
});

const sideIconClass = computed(() => (props.side === "source" ? "text-info" : "text-error"));

const cardBorderClass = computed(() => {
  if (props.side === "target" && selectedAccount.value?.env === "prod") {
    return "ring-2 ring-error/60";
  }
  return props.side === "source" ? "border-t-2 border-t-info/70" : "border-t-2 border-t-error/70";
});
</script>
