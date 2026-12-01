<template>
  <div class="space-y-3">
    <UFormField label="常用账号">
      <template #hint>
        <UBadge v-if="dirty" color="warning" variant="subtle" size="xs">已修改未保存</UBadge>
      </template>
      <div class="flex gap-2">
        <USelect
          :model-value="accountId || NONE_VALUE"
          :items="accountItems"
          value-key="value"
          class="flex-1 min-w-0"
          :disabled="disabled"
          @update:model-value="onAccountChange"
        />
        <UButton
          color="neutral"
          variant="outline"
          icon="i-lucide-bookmark-plus"
          :disabled="disabled || !config.host.trim() || !config.username.trim()"
          @click="$emit('save')"
        >
          保存
        </UButton>
        <UButton
          color="neutral"
          variant="outline"
          icon="i-lucide-trash-2"
          :disabled="disabled || !accountId"
          title="删除当前选中的常用账号"
          @click="$emit('delete')"
        />
      </div>
    </UFormField>

    <div class="grid grid-cols-3 gap-3">
      <UFormField label="主机地址" class="col-span-2">
        <UInput
          :model-value="config.host"
          placeholder="例如 127.0.0.1 或 db.internal"
          class="w-full font-mono"
          :disabled="disabled"
          @update:model-value="patch({ host: String($event ?? '') })"
        />
      </UFormField>
      <UFormField label="端口">
        <UInput
          :model-value="portText"
          inputmode="numeric"
          :placeholder="String(defaultPort)"
          class="w-full font-mono tabular-nums"
          :disabled="disabled"
          @update:model-value="onPortInput"
          @blur="onPortBlur"
        />
      </UFormField>
    </div>

    <div class="grid grid-cols-2 gap-3">
      <UFormField label="用户名">
        <UInput
          :model-value="config.username"
          placeholder="root"
          class="w-full font-mono"
          :disabled="disabled"
          @update:model-value="patch({ username: String($event ?? '') })"
        />
      </UFormField>
      <UFormField label="密码">
        <UInput
          :type="showPassword ? 'text' : 'password'"
          :model-value="config.password"
          placeholder="可留空"
          class="w-full font-mono"
          :disabled="disabled"
          @update:model-value="patch({ password: String($event ?? '') })"
        >
          <template #trailing>
            <UButton
              color="neutral"
              variant="link"
              size="xs"
              :icon="showPassword ? 'i-lucide-eye-off' : 'i-lucide-eye'"
              :aria-label="showPassword ? '隐藏密码' : '显示密码'"
              @click="showPassword = !showPassword"
            />
          </template>
        </UInput>
      </UFormField>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 连接表单（按全局引擎过滤后的常用账号 + 主机/端口/用户名/密码）。
 * UX-09：支持显式脱钩常用账号、提示已修改未保存。
 * UX-13：移除单卡引擎选择，避免用户配出异构组合。
 * UX-20：支持密码显隐、端口清空不强行跳 0、删除按钮无选中时禁用。
 */
import type { DbAccount, DbConfig } from "~/types/db";
import { defaultPortOf } from "#shared/utils/endpoint";
import { ENV_META } from "~/utils/format";

const NONE_VALUE = "__manual__";

const props = defineProps<{
  config: DbConfig;
  accountId: string;
  accounts: DbAccount[];
  dirty: boolean;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  "update:config": [value: DbConfig];
  "update:accountId": [value: string];
  save: [];
  delete: [];
}>();

const showPassword = ref(false);
const portText = ref(props.config.port ? String(props.config.port) : "");

const defaultPort = computed(() => defaultPortOf(props.config.engine));

watch(
  [() => props.config.port, () => props.accountId, () => props.config.engine],
  ([val]) => {
    const next = val ? String(val) : String(defaultPort.value);
    if (portText.value !== next) {
      portText.value = next;
    }
  }
);

const accountItems = computed(() => {
  const matched = props.accounts
    .filter((a) => a.engine === props.config.engine)
    .map((account) => {
      const envTag = account.env ? `[${ENV_META[account.env].label}] ` : "";
      return {
        label: `${envTag}${account.name} (${account.host}:${account.port})`,
        value: account.id,
      };
    });
  return [{ label: "手动输入（不关联常用账号）", value: NONE_VALUE }, ...matched];
});

function patch(partial: Partial<DbConfig>) {
  emit("update:config", { ...props.config, ...partial });
}

function onPortInput(raw: string | number | undefined) {
  const digits = String(raw ?? "").replace(/\D/g, "").slice(0, 5);
  portText.value = digits;
  if (digits) {
    patch({ port: Number(digits) });
  }
}

function onPortBlur() {
  if (!portText.value) {
    portText.value = String(defaultPort.value);
    patch({ port: defaultPort.value });
  }
}

function onAccountChange(val: string | undefined) {
  emit("update:accountId", !val || val === NONE_VALUE ? "" : val);
}
</script>
