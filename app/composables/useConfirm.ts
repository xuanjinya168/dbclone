/**
 * 把「确认弹窗」封装成可 await 的 Promise。
 * 调用 askConfirm() 会打开弹窗并卡住，用户点确认/取消后 Promise 才结束。
 * 这样删除账号、开始同步这些危险操作可以写成 if (!(await askConfirm(...))) return。
 */
export function useConfirm() {
  const confirmOpen = ref(false);
  const confirmTitle = ref("");
  const confirmDesc = ref("");
  const confirmColor = ref<"primary" | "error">("primary");
  // 当前这次弹窗对应的 resolve。同时只允许一个确认框。
  let confirmResolver: ((ok: boolean) => void) | null = null;

  function askConfirm(title: string, description: string, color: "primary" | "error" = "primary") {
    confirmTitle.value = title;
    confirmDesc.value = description;
    confirmColor.value = color;
    confirmOpen.value = true;
    return new Promise<boolean>((resolve) => {
      confirmResolver = resolve;
    });
  }

  function resolveConfirm(ok: boolean) {
    confirmOpen.value = false;
    confirmResolver?.(ok);
    confirmResolver = null;
  }

  return {
    confirmOpen,
    confirmTitle,
    confirmDesc,
    confirmColor,
    askConfirm,
    resolveConfirm,
  };
}
