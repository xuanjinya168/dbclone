<template>
  <UModal
    :open="open"
    :title="existingAccount ? '保存或更新常用账号' : '保存常用账号'"
    description="将当前卡片的主机、端口、用户名、密码与环境标签保存在本机 data/db-accounts.json。"
    @update:open="$emit('update:open', $event)"
  >
    <template #body>
      <div class="space-y-4">
        <UAlert
          v-if="existingAccount"
          color="info"
          variant="subtle"
          icon="i-lucide-info"
          :title="`当前关联账号：「${existingAccount.name}」`"
          description="您可以选择「覆盖更新原账号」，或点击「另存为新账号」保留原配置不变。"
        />

        <UFormField label="账号名称">
          <UInput
            v-model="localName"
            autofocus
            placeholder="例如：本地测试 MySQL"
            class="w-full"
            @keydown.enter.prevent="submitDefault"
          />
        </UFormField>

        <UFormField
          label="环境风险标签（推荐设置）"
          description="将生产库标记为「生产」后，误选为目标库时会触发高危提示与主机名输入解锁。"
        >
          <div class="grid grid-cols-4 gap-2">
            <button
              v-for="item in envOptions"
              :key="item.value"
              type="button"
              class="rounded-lg border px-2.5 py-2 text-center text-xs font-medium transition-colors"
              :class="
                localEnv === item.value
                  ? envActiveClass(item.value)
                  : 'border-default bg-elevated text-default hover:bg-muted/60'
              "
              @click="localEnv = item.value"
            >
              {{ item.label }}
            </button>
          </div>
        </UFormField>
      </div>
    </template>

    <template #footer>
      <div class="flex flex-wrap justify-end gap-2 w-full">
        <UButton color="neutral" variant="outline" @click="$emit('update:open', false)">取消</UButton>
        <UButton
          v-if="existingAccount"
          color="neutral"
          variant="soft"
          :disabled="!localName.trim()"
          @click="$emit('save', { mode: 'create', name: localName.trim(), env: localEnv })"
        >
          另存为新账号
        </UButton>
        <UButton
          color="primary"
          :disabled="!localName.trim()"
          @click="submitDefault"
        >
          {{ existingAccount ? "覆盖更新原账号" : "保存新账号" }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>

<script setup lang="ts">
/**
 * 保存常用账号弹窗（UX-09 & UX-20）：
 * - 明确拆分「覆盖更新原账号」与「另存为新账号」，消除改名却静默覆盖旧账号的模式错误；
 * - 支持 Enter 直接提交与环境风险标签。
 */
import type { AccountEnv, DbAccount } from "~/types/db";
import { ENV_META } from "~/utils/format";

const props = defineProps<{
  open: boolean;
  defaultName: string;
  defaultEnv: AccountEnv;
  existingAccount: DbAccount | null;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  save: [payload: { mode: "update" | "create"; name: string; env: AccountEnv }];
}>();

const localName = ref("");
const localEnv = ref<AccountEnv>("local");

const envOptions: { value: AccountEnv; label: string }[] = [
  { value: "local", label: ENV_META.local.label },
  { value: "test", label: ENV_META.test.label },
  { value: "staging", label: ENV_META.staging.label },
  { value: "prod", label: ENV_META.prod.label },
];

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      localName.value = props.defaultName;
      localEnv.value = props.defaultEnv;
    }
  }
);

function submitDefault() {
  const name = localName.value.trim();
  if (!name) return;
  emit("save", {
    mode: props.existingAccount ? "update" : "create",
    name,
    env: localEnv.value,
  });
}

function envActiveClass(env: AccountEnv): string {
  if (env === "prod") return "border-error bg-error/15 text-error";
  if (env === "staging") return "border-warning bg-warning/15 text-warning";
  if (env === "test") return "border-info bg-info/15 text-info";
  return "border-primary bg-primary/15 text-primary";
}
</script>
