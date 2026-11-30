import type { DbAccount, DbConfig } from "~/types/db";

/**
 * 常用账号列表与“已修改未保存”检测（UX-09）。
 */
export async function useAccounts() {
  const accounts = ref<DbAccount[]>([]);
  const { data } = await useFetch<{ success: boolean; data: DbAccount[] }>("/api/accounts");
  if (data.value?.success) {
    accounts.value = data.value.data || [];
  }

  async function loadAccounts() {
    try {
      const res = await $fetch<{ success: boolean; data: DbAccount[] }>("/api/accounts");
      if (res.success) accounts.value = res.data || [];
    } catch {
      // 网络波动时保留现有内存列表，避免把下拉选项清空
    }
  }

  /** 判断表单是否已偏离所选常用账号，用于提示“已修改”并避免静默覆盖原账号。 */
  function isAccountDirty(config: DbConfig, accountId: string): boolean {
    if (!accountId) return false;
    const acc = accounts.value.find((item) => item.id === accountId);
    if (!acc) return false;
    return (
      acc.engine !== config.engine ||
      acc.host.trim() !== config.host.trim() ||
      Number(acc.port) !== Number(config.port) ||
      acc.username.trim() !== config.username.trim() ||
      (acc.password || "") !== (config.password || "")
    );
  }

  return { accounts, loadAccounts, isAccountDirty };
}
