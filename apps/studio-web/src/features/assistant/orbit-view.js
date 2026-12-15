import { createConversationState, mountConversation } from "../../../vendor/orbit-runtime/conversation-svelte/orbit-conversation-svelte.js";
import { attachOrbitOverlays } from "./orbit-overlays.js";
import { locale, t, onLocaleChange } from "../../shared/i18n.js";

const events = ["ready", "state-change", "send", "error"];

export function createOrbitView(root) {
  let handle, tray, overlays;
  let snapshot = createConversationState();
  const composer = () => root.querySelector('[part="composer"]');
  const field = () => composer()?.querySelector("textarea");
  const plus = () => composer()?.querySelector("[data-composer-add]");

  function mount(props, drawDraft) {
    const listeners = Object.fromEntries(events.map(key => {
      const name = "agent-conversation-" + key;
      return [name, event => {
        if (event.detail?.state) snapshot = event.detail.state;
        root.dispatchEvent(new CustomEvent(name, { detail: event.detail }));
      }];
    }));
    handle = mountConversation(root, props, listeners);
    overlays = attachOrbitOverlays(root);
    // The standalone mount has no plain-DOM slot API. The composer footer's
    // public part is stable; keep the app-owned tray outside Svelte's nodes.
    const footer = composer();
    if (tray && footer) footer.before(tray);
    const fallback = document.createElement("button");
    fallback.type = "button"; fallback.className = "orbit-offline-draft";
    fallback.textContent = t("draft");
    fallback.onclick = () => drawDraft(fallback);
    if (footer) footer.after(fallback);
    const syncFallback = () => {
      const trigger = plus();
      fallback.hidden = Boolean(trigger && !trigger.disabled);
      const empty = root.querySelector(".empty");
      if (empty && ["发一条消息开始","Start a conversation"].includes(empty.textContent.trim()) && empty.textContent !== t("start")) empty.textContent = t("start");
    };
    syncFallback();
    const stopLocale = onLocaleChange(() => {
      handle.api.locale = locale();
      handle.api.composerActions = props.composerActions.map(action =>
        action.id === "reidom-music-draft" ? {...action, label:t("draft")} : action);
      fallback.textContent = t("draft");
      syncFallback();
    });
    const observer = new MutationObserver(syncFallback);
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled"] });
    window.addEventListener("pagehide", () => {
      stopLocale(); observer.disconnect(); overlays?.(); void handle?.destroy();
    }, { once: true });
  }
  return {
    mount,
    setTray(element) { tray = element; },
    get state() { return snapshot; },
    get conversationId() { return snapshot.conversationId; },
    get draft() { return field()?.value || ""; },
    set draft(text) {
      const input = field();
      if (!input || input.value === text) return;
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    },
    addEventListener: (...args) => root.addEventListener(...args),
    focusComposer: () => handle?.api.focusComposer(),
    openConversation: id => handle?.api.openConversation(id),
    saveConversation: () => handle?.api.saveConversation(),
    refreshProviders: () => handle?.api.refreshProviders(),
    disconnect: () => handle?.api.disconnect(),
    trigger: plus,
  };
}
