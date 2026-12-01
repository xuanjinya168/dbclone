/**
 * 执行前影响面预检弹窗的状态与异步序号控制。
 */
import type { Ref } from "vue";
import type { ConnStatus, DbConfig, PreflightReport } from "~/types/db";
import { extractErrorMessage } from "~/utils/format";

type PreflightDeps = {
  source: Ref<DbConfig>;
  target: Ref<DbConfig>;
  targetStatus: Ref<ConnStatus>;
};

export function usePreflight({ source, target, targetStatus }: PreflightDeps) {
  const preflightOpen = ref(false);
  const preflightLoading = ref(false);
  const preflightError = ref("");
  const preflightReport = ref<PreflightReport | null>(null);
  const preflightMap = ref<Record<string, string[]>>({});
  let seqCounter = 0;

  watch(preflightOpen, (open) => {
    if (!open) {
      seqCounter += 1;
      preflightLoading.value = false;
    }
  });

  async function runPreflight() {
    const seq = ++seqCounter;
    preflightLoading.value = true;
    preflightError.value = "";
    preflightReport.value = null;
    try {
      const res = await $fetch<{ success: boolean; message?: string; data?: PreflightReport }>("/api/preflight", {
        method: "POST",
        body: {
          sourceConfig: source.value,
          targetConfig: target.value,
          dbTableMap: preflightMap.value,
        },
      });
      if (seq !== seqCounter || !preflightOpen.value) return;
      if (!res.success || !res.data) {
        preflightError.value = res.message || "预检失败";
        return;
      }
      preflightReport.value = res.data;
      targetStatus.value = { state: "ok", message: "预检已连通" };
    } catch (err) {
      if (seq !== seqCounter || !preflightOpen.value) return;
      preflightError.value = extractErrorMessage(err);
    } finally {
      if (seq === seqCounter) {
        preflightLoading.value = false;
      }
    }
  }

  function openPreflight(dbTableMap: Record<string, string[]>) {
    preflightMap.value = dbTableMap;
    preflightOpen.value = true;
    runPreflight();
  }

  return {
    preflightOpen,
    preflightLoading,
    preflightError,
    preflightReport,
    preflightMap,
    openPreflight,
    runPreflight,
  };
}
