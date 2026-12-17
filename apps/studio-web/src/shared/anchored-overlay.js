import { fitOverlay } from "./overlay-position.js";

let active;
let listening = false;

function viewport() {
  const box = window.visualViewport;
  const left = box?.offsetLeft ?? 0, top = box?.offsetTop ?? 0;
  return { left, top, right: left + (box?.width ?? innerWidth), bottom: top + (box?.height ?? innerHeight) };
}

function listen() {
  if (listening) return;
  listening = true;
  document.addEventListener("pointerdown", event => {
    if (active && !active.contains(event)) active.close();
  }, true);
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !active || event.defaultPrevented) return;
    // The inner picker owns the first Escape; keep its parent menu open.
    if (CSS.supports("selector(select:open)") && active.contains(event) &&
        event.target.closest?.("select:open")) {
      event.stopImmediatePropagation();
      return;
    }
    event.preventDefault(); event.stopImmediatePropagation();
    active.close(true);
  }, true);
  document.addEventListener("beforetoggle", event => {
    if (event.target instanceof HTMLDialogElement && event.newState === "open") active?.close();
  }, true);
  document.addEventListener("scroll", event => {
    if (active && !active.contains(event)) active.viewportChanged();
  }, true);
  const moved = () => active?.viewportChanged();
  window.addEventListener("resize", moved);
  window.visualViewport?.addEventListener("resize", moved);
  window.visualViewport?.addEventListener("scroll", moved);
}

/** Transient panels use the browser's top layer; they never compete with DAW track z-indexes. */
export function createAnchoredOverlay(panel, { anchor, side, align, gap, onDismiss, dismissOnMove = false } = {}) {
  listen();
  const native = typeof panel.showPopover === "function";
  panel.classList.add("anchored-overlay");
  if (native) panel.setAttribute("popover", "manual");
  let point = null;
  let placeholder = null;
  let frame = 0;
  function reposition() {
    if (active !== api) return;
    if (anchor && (!anchor.isConnected || !anchor.getClientRects().length)) { api.close(); return; }
    const safe = viewport();
    const origin = point ?? anchor?.getBoundingClientRect();
    if (!origin) { api.close(); return; }
    panel.style.maxWidth = Math.max(1, safe.right - safe.left - 16) + "px";
    // Measure natural height, not the last placement's scroll limit.
    panel.style.maxHeight = "none";
    const { width, height } = panel.getBoundingClientRect();
    const result = fitOverlay({ viewport: safe, anchor: origin, width, height, side, align, gap });
    panel.style.left = Math.round(result.left) + "px";
    panel.style.top = Math.round(result.top) + "px";
    panel.style.maxHeight = Math.floor(result.maxHeight) + "px";
  }
  const api = {
    contains(event) {
      const path = event.composedPath();
      return path.includes(panel) || path.includes(anchor);
    },
    viewportChanged() {
      if (dismissOnMove) { api.close(); return; }
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; reposition(); });
    },
    reposition,
    open(origin = null) {
      if (active === api) { point = origin; reposition(); return; }
      active?.close();
      point = origin;
      if (!native) {
        placeholder = document.createComment("overlay");
        panel.before(placeholder);
        (panel.closest("dialog[open]") || document.body).append(panel);
      }
      panel.classList.add("is-overlay-open");
      if (native) panel.showPopover();
      active = api;
      reposition();
    },
    close(restoreFocus = false) {
      if (active !== api) return;
      active = undefined;
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      if (native && panel.isConnected) panel.hidePopover();
      panel.classList.remove("is-overlay-open");
      if (placeholder) { placeholder.replaceWith(panel); placeholder = null; }
      onDismiss?.();
      if (restoreFocus && anchor?.isConnected) anchor.focus({ preventScroll: true });
    },
  };
  return api;
}

export function bindDetailsOverlay(details, panel, { closeOnAction = false, ...options } = {}) {
  const summary = details.querySelector("summary");
  const overlay = createAnchoredOverlay(panel, { ...options, anchor: summary, onDismiss: () => { details.open = false; } });
  const sync = () => details.open ? overlay.open() : overlay.close();
  details.addEventListener("toggle", sync);
  if (closeOnAction) panel.addEventListener("click", event => {
    if (event.target.closest("button:not(:disabled)")) overlay.close();
  });
  sync();
  return {
    open() { details.open = true; sync(); },
    close() { details.open = false; overlay.close(); },
  };
}
