export function bindStudioDialog(dialog) {
  const feedback = dialog.querySelector("[data-dialog-status]");
  const cancel = [...dialog.querySelectorAll("[data-dialog-close]")];
  let returnFocus, pending = false;

  function close() { if (!pending) dialog.close(); }
  for (const button of cancel) button.addEventListener("click", close);
  dialog.addEventListener("cancel", event => { if (pending) event.preventDefault(); });
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    if (returnFocus?.isConnected && returnFocus.getClientRects().length &&
        (!document.querySelector("dialog[open]") || returnFocus.closest("dialog[open]")))
      returnFocus.focus({preventScroll:true});
    returnFocus = null;
  });

  return {
    get pending() { return pending; },
    show({ focus, trigger = document.activeElement, allowNested = false } = {}) {
      if (dialog.open || (!allowNested && document.querySelector("dialog[open]"))) return false;
      returnFocus = trigger?.closest?.("[data-chrome-menu]")?.querySelector("summary") ?? trigger;
      if (!dialog.isConnected) document.body.append(dialog);
      dialog.showModal();
      focus?.focus({preventScroll:true});
      return true;
    },
    close,
    setPending(value) {
      pending = value;
      dialog.setAttribute("aria-busy", String(value));
      for (const button of cancel) button.disabled = value;
    },
    message(text = "", error = false) {
      if (!feedback) return;
      feedback.toggleAttribute("data-error", error);
      feedback.textContent = text;
    },
  };
}
