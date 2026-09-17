export function useConfirm() {
  const confirmOpen = ref(false);
  const confirmTitle = ref("");
  const confirmDesc = ref("");
  const confirmColor = ref<"primary" | "error">("primary");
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
