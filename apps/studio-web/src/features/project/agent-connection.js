import { locale, t } from "../../shared/i18n.js";
import { bindStudioDialog } from "../../shared/studio-dialog.js";

export function openAgentConnection({ invoke, returnFocus }) {
  if (document.querySelector("dialog[open]")) return;
  const dialog = document.createElement("dialog");
  dialog.className = "settings-dialog studio-dialog agent-connection-dialog";
  dialog.setAttribute("aria-labelledby", "agent-connection-title");
  dialog.innerHTML = `
    <form>
      <header class="studio-dialog-header"><h2 id="agent-connection-title">${t("agent")}</h2></header>
      <div class="studio-dialog-body">
        <p>${t("agentSetupHint")}</p>
        <pre data-prompt tabindex="0" aria-label="${t("setupPrompt")}" hidden></pre>
      </div>
      <footer class="studio-dialog-footer">
        <small data-dialog-status role="status"></small>
        <button type="button" data-dialog-close>${t("close")}</button>
        <button data-copy type="button" class="dialog-primary" disabled>${t("copySetupPrompt")}</button>
      </footer>
    </form>`;
  const prompt = dialog.querySelector("[data-prompt]");
  const modal = bindStudioDialog(dialog);
  const copy = dialog.querySelector("[data-copy]");
  async function load() {
    modal.message(t("preparingPrompt"));
    copy.disabled = true;
    copy.textContent = t("copySetupPrompt");
    try {
      const { prompt: text } = await invoke("agent_setup", { locale:locale() });
      if (typeof text !== "string" || !text.trim()) throw new Error("未返回安装提示词");
      prompt.textContent = text;
      prompt.hidden = false;
      modal.message();
    } catch {
      modal.message(t("agentSetupError"), true);
      copy.textContent = t("retry");
    } finally {
      copy.disabled = false;
    }
  }
  copy.onclick = async () => {
    if (!prompt.textContent) return load();
    try {
      await navigator.clipboard.writeText(prompt.textContent);
      modal.message(t("copied"));
    } catch {
      prompt.focus();
      const range = document.createRange();
      range.selectNodeContents(prompt);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      modal.message(t("manualCopy"));
    }
  };
  dialog.addEventListener("close", () => dialog.remove(), { once:true });
  if (modal.show({trigger:returnFocus, focus:dialog.querySelector("[data-dialog-close]")})) void load();
}
