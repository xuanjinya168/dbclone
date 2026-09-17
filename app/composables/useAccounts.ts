import type { DbAccount } from "~/types/db";

/**
 * 常用账号列表。
 * 首次用 useFetch（带 SSR/水合），之后增删改用 $fetch 再拉一遍。
 */
export async function useAccounts() {
  const accounts = ref<DbAccount[]>([]);
  const { data } = await useFetch<{ success: boolean; data: DbAccount[] }>("/api/accounts");
  if (data.value?.success) {
    accounts.value = data.value.data || [];
  }

  async function loadAccounts() {
    const res = await $fetch<{ success: boolean; data: DbAccount[] }>("/api/accounts");
    if (res.success) accounts.value = res.data || [];
  }

  return { accounts, loadAccounts };
}
