import type { DbAccount } from "~/types/db";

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
