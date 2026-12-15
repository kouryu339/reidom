import { t } from "../../shared/i18n.js";
import { bindStudioDialog } from "../../shared/studio-dialog.js";

export function requestNewProject(apply) {
  const dialog = document.createElement("dialog");
  dialog.className = "settings-dialog studio-dialog";
  dialog.setAttribute("aria-labelledby", "new-project-title");
  dialog.innerHTML = `
    <form>
      <header class="studio-dialog-header"><h2 id="new-project-title">${t("create")}</h2></header>
      <div class="studio-dialog-body">
        <label>${t("name")}<input name="name" maxlength="120" required></label>
        <label>${t("tempo")}<input name="tempo" type="number" min="20" max="300" step="1" value="120" required></label>
      </div>
      <footer class="studio-dialog-footer"><p data-dialog-status role="status"></p><button type="button" data-dialog-close>${t("cancel")}</button><button type="submit" class="dialog-primary">${t("createConfirm")}</button></footer>
    </form>`;
  const modal = bindStudioDialog(dialog);
  const form = dialog.querySelector("form");
  const name = form.elements.namedItem("name"), tempo = form.elements.namedItem("tempo");
  const submit = form.querySelector('[type="submit"]');
  name.value = t("untitled");
  return new Promise((resolve) => {
    let result = null;
    dialog.addEventListener("close", () => { dialog.remove(); resolve(result); }, { once:true });
    form.onsubmit = async event => {
      event.preventDefault();
      if (modal.pending) return;
      if (!name.value.trim()) { name.setCustomValidity(t("missingName")); name.reportValidity(); return; }
      const draft = {name:name.value.trim(),tempo:tempo.valueAsNumber};
      modal.setPending(true);
      modal.message(t("creatingProject"));
      name.disabled = tempo.disabled = submit.disabled = true;
      try {
        result = await apply(draft);
        dialog.close();
      } catch (error) {
        modal.message(`${t("createProjectFailed")}：${error.message || String(error)}`, true);
      } finally {
        modal.setPending(false);
        name.disabled = tempo.disabled = submit.disabled = false;
        if (dialog.open) submit.focus({preventScroll:true});
      }
    };
    form.addEventListener("input", () => { name.setCustomValidity(""); modal.message(); });
    if (!modal.show({focus:name})) { resolve(null); return; }
    name.select();
  });
}
