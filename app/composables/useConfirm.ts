/**
 * 把「确认弹窗」封装成可 await 的 Promise。
 *
 * UX-05 修复：监听 confirmOpen 变为 false（例如用户按 Esc、点右上角 × 或点遮罩），
 * 自动 resolve(false)，彻底消除确认框关闭后 Promise 永久挂起的问题。
 */
export function useConfirm() {
  const confirmOpen = ref(false);
  const confirmTitle = ref("");
  const confirmDesc = ref("");
  const confirmColor = ref<"primary" | "error">("primary");
  const confirmLabel = ref("确认");
  let confirmResolver: ((ok: boolean) => void) | null = null;

  function settle(ok: boolean) {
    const resolver = confirmResolver;
    confirmResolver = null;
    resolver?.(ok);
  }

  function askConfirm(
    title: string,
    description: string,
    color: "primary" | "error" = "primary",
    okLabel = "确认"
  ) {
    // 若上一个未结案，先安全取消，避免悬空
    if (confirmResolver) settle(false);
    confirmTitle.value = title;
    confirmDesc.value = description;
    confirmColor.value = color;
    confirmLabel.value = okLabel;
    confirmOpen.value = true;
    return new Promise<boolean>((resolve) => {
      confirmResolver = resolve;
    });
  }

  function resolveConfirm(ok: boolean) {
    confirmOpen.value = false;
    settle(ok);
  }

  watch(confirmOpen, (open) => {
    if (!open && confirmResolver) {
      settle(false);
    }
  });

  onUnmounted(() => {
    if (confirmResolver) settle(false);
  });

  return {
    confirmOpen,
    confirmTitle,
    confirmDesc,
    confirmColor,
    confirmLabel,
    askConfirm,
    resolveConfirm,
  };
}
