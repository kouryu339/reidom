import { createAnchoredOverlay } from "../../shared/anchored-overlay.js";

// Keep the release bundle intact. Adapt only the two panels which need to
// escape the dock's clipping container.
export function attachOrbitOverlays(root) {
  let menu, menuOverlay, provider;
  function sync() {
    const nextMenu = root.querySelector('[part="composer"] .composer-menu');
    if (nextMenu !== menu) {
      menuOverlay?.close();
      menu = nextMenu;
      menuOverlay = null;
      const anchor = root.querySelector('[part="composer"] button[aria-expanded="true"]');
      if (menu && anchor) {
        const current = menu;
        menu.style.removeProperty("bottom");
        menuOverlay = createAnchoredOverlay(menu, { anchor, side:"above", align:"end", onDismiss() {
          queueMicrotask(() => {
            if (current.isConnected && anchor.getAttribute("aria-expanded") === "true") anchor.click();
          });
        } });
        menuOverlay.open();
      }
    }
    const nextProvider = root.querySelector(".provider-editor-backdrop");
    if (nextProvider !== provider) {
      const returning = provider && !nextProvider;
      provider = nextProvider;
      if (provider) showProvider(provider);
      if (returning) root.querySelector('[data-tone="model"]')?.focus({ preventScroll:true });
    }
  }
  const observer = new MutationObserver(sync);
  observer.observe(root, { childList:true, subtree:true });
  sync();
  return () => { observer.disconnect(); menuOverlay?.close(); provider?.hidePopover?.(); };
}

function showProvider(backdrop) {
  backdrop.classList.add("orbit-provider-modal");
  backdrop.setAttribute("popover", "manual");
  backdrop.showPopover?.();
  const controls = () => [...backdrop.querySelectorAll("button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)")]
    .filter(node => node.getClientRects().length);
  controls()[0]?.focus({ preventScroll:true });
  backdrop.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation();
      const cancel = [...backdrop.querySelectorAll("button")].find(button => /^(取消|Cancel)$/.test(button.textContent.trim()));
      cancel?.click();
    }
    if (event.key !== "Tab") return;
    const parts = controls();
    const boundary = event.shiftKey ? parts[0] : parts.at(-1);
    if (!parts.includes(document.activeElement) || document.activeElement === boundary) {
      event.preventDefault();
      (event.shiftKey ? parts.at(-1) : parts[0])?.focus();
    }
  });
}
