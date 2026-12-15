import { bindStudioDialog } from "./studio-dialog.js";
import { t } from "./i18n.js";

let active = false;

export function showDialog({ title, message = "", confirmLabel = "确定", value, maxLength = 80, danger = false }) {
  if (active) return Promise.resolve(null);
  active = true;
  const dialog = document.createElement("dialog");
  dialog.className = "settings-dialog studio-dialog studio-confirm-dialog";
  dialog.setAttribute("aria-labelledby", "app-dialog-title");
  const form = document.createElement("form");
  const header = document.createElement("header"); header.className = "studio-dialog-header";
  const body = document.createElement("div"); body.className = "studio-dialog-body";
  const heading = document.createElement("h2");
  heading.id = "app-dialog-title"; heading.textContent = title;
  header.append(heading);
  if (message) {
    const copy = document.createElement("p");
    copy.id = "app-dialog-message"; copy.textContent = message;
    dialog.setAttribute("aria-describedby", copy.id); body.append(copy);
  }
  let input;
  if (value !== undefined) {
    const label = document.createElement("label"); label.textContent = "名称";
    input = document.createElement("input"); input.value = value; input.required = true; input.maxLength = maxLength;
    input.addEventListener("input", () => input.setCustomValidity(""));
    label.append(input); body.append(label);
  }
  const footer = document.createElement("footer");
  footer.className = "studio-dialog-footer";
  const cancel = document.createElement("button"); cancel.type = "button"; cancel.textContent = t("cancel"); cancel.dataset.dialogClose = "";
  const confirm = document.createElement("button"); confirm.type = "submit"; confirm.textContent = confirmLabel;
  confirm.className = danger ? "dialog-danger" : "dialog-primary";
  footer.append(cancel, confirm); form.append(header, body, footer); dialog.append(form);
  const modal = bindStudioDialog(dialog);
  return new Promise(resolve => {
    let result = null;
    dialog.addEventListener("close", () => {
      active = false; dialog.remove();
      resolve(result);
    }, { once: true });
    form.onsubmit = event => {
      event.preventDefault();
      if (input && !input.value.trim()) { input.setCustomValidity("请输入名称"); input.reportValidity(); return; }
      result = input ? input.value.trim() : true; dialog.close();
    };
    if (!modal.show({focus:input || cancel,allowNested:true})) { active = false; resolve(null); return; }
    input?.select();
  });
}

export async function confirmAction(message, title = "确认操作", confirmLabel = "确定") {
  return await showDialog({ title, message, confirmLabel, danger: true }) === true;
}

export function requestName(title, value) { return showDialog({ title, value, confirmLabel: "保存" }); }
