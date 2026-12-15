import { t } from "../../shared/i18n.js";

export function createDisbandSettings({dialog, invoke, setPending}) {
  const form = dialog.querySelector("#disband-settings");
  const input = form.querySelector("input");
  const save = form.querySelector("[type=submit]");
  const remove = form.querySelector("[data-remove]");
  const feedback = form.querySelector("[role=status]");
  let stored = false;
  let confirming = false;
  let busy = false;

  function update() {
    save.disabled = busy || !input.value.trim();
    remove.disabled = input.disabled = busy;
    remove.hidden = !stored;
    remove.textContent = t(confirming ? "disbandConfirm" : "disbandRemove");
    save.textContent = t(stored ? "disbandReplace" : "save");
  }

  async function change(action) {
    if (busy) return;
    busy = true;
    confirming = false;
    setPending(true);
    update();
    feedback.removeAttribute("data-error");
    feedback.textContent = t("disbandBusy");
    try {
      stored = await invoke("disband_credential", {action, key:action === "save" ? input.value.trim() : null});
      input.value = "";
      feedback.textContent = t(stored ? "disbandStored" : "disbandEmpty");
    } catch {
      feedback.setAttribute("data-error", "");
      feedback.textContent = t("disbandError");
    } finally {
      busy = false;
      setPending(false);
      update();
      if (action !== "status") input.focus();
    }
  }
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!save.disabled) void change("save");
  });
  remove.addEventListener("click", () => {
    if (confirming) return void change("remove");
    confirming = true;
    update();
  });
  remove.addEventListener("blur", () => { confirming = false; update(); });
  input.addEventListener("input", update);
  return {
    load: () => change("status"),
    reset() { input.value = ""; confirming = stored = false; feedback.textContent = ""; update(); },
  };
}
