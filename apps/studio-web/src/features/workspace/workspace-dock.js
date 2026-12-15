import { onLocaleChange, t } from "../../shared/i18n.js";

export function createWorkspaceDock({ shell, rail }) {
  const panels = new Map();
  let active = null;
  let opener = null;

  function register(id, { panel, label, triggers, onShow }) {
    panels.set(id, { panel, label, triggers, onShow });
    for (const trigger of triggers) {
      trigger.setAttribute("aria-controls", panel.id);
      trigger.addEventListener("click", () => toggle(id, trigger));
    }
    render();
  }

  function translate() {
    rail.setAttribute("aria-label", t("workspaceTools"));
    for (const { panel, label, triggers } of panels.values()) {
      panel.setAttribute("aria-label", t(label));
      triggers[0].title = t(label);
      triggers[0].setAttribute("aria-label", t(label));
    }
  }

  function render() {
    shell.classList.toggle("dock-collapsed", active === null);
    for (const [id, { panel, triggers }] of panels) {
      panel.hidden = id !== active;
      for (const trigger of triggers)
        trigger.setAttribute("aria-expanded", String(id === active));
    }
    translate();
  }

  function open(id, trigger) {
    const view = panels.get(id);
    if (!view) return;
    active = id;
    opener = trigger || view.triggers[0];
    render();
    return view.onShow?.();
  }

  function close(restoreFocus = false) {
    if (active === null) return;
    const { panel } = panels.get(active);
    const restore = restoreFocus || panel.contains(document.activeElement);
    active = null;
    render();
    if (restore) opener?.focus({ preventScroll: true });
    opener = null;
  }

  function toggle(id, trigger) {
    if (id === active) close();
    else void open(id, trigger);
  }

  shell.addEventListener("keydown", event => {
    if (event.key !== "Escape" || active === null || event.defaultPrevented) return;
    if (!panels.get(active).panel.contains(event.target) && !rail.contains(event.target)) return;
    close(true);
    event.stopPropagation();
  });
  onLocaleChange(translate);

  return { register, open, close };
}
