import { createAnchoredOverlay } from "./anchored-overlay.js";

export function createContextMenu(report, enabled = () => true) {
  let menu = null, overlay = null;
  const close = () => overlay?.close();
  return { close, open(event, actions, trigger) {
    event.preventDefault(); event.stopPropagation(); close();
    if (!actions.length) return;
    const anchor = trigger || event.target.closest(".clip, header, canvas");
    menu = document.createElement("div");
    menu.className = "arrangement-context-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "编辑操作");
    const owner = event.composedPath().find(node => node instanceof HTMLDialogElement && node.open);
    (owner || document.body).append(menu);
    overlay = createAnchoredOverlay(menu, { anchor, dismissOnMove: true, gap: 4, onDismiss() {
      menu.remove(); menu = null; overlay = null;
    } });
    for (const action of actions) {
      const button = document.createElement("button");
      button.type = "button"; button.textContent = action.label;
      button.setAttribute("role", "menuitem"); button.disabled = Boolean(action.disabled);
      if (action.danger) button.className = "danger";
      button.onclick = async () => {
        overlay.close(true);
        if (!enabled() && !action.readonly) return;
        try { await action.run(); } catch (error) { report(error.message); }
      };
      menu.append(button);
    }
    const controls = () => [...menu.querySelectorAll("button:not(:disabled)")];
    menu.addEventListener("keydown", event => {
      const buttons = controls();
      if (!buttons.length || !["ArrowDown", "ArrowUp", "Home", "End", "Tab"].includes(event.key)) return;
      if (event.key === "Tab") { overlay.close(true); return; }
      event.preventDefault();
      const current = buttons.indexOf(document.activeElement);
      const offset = event.key === "ArrowDown" ? 1 : -1;
      const index = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
        : (current + offset + buttons.length) % buttons.length;
      buttons[index].focus();
    });
    overlay.open(trigger ? null : { left: event.clientX, right: event.clientX, top: event.clientY, bottom: event.clientY });
    if (menu) controls()[0]?.focus({ preventScroll: true });
  } };
}
