import { bindStudioDialog } from "../../shared/studio-dialog.js";
import { createDeviceSettingsController } from "./device-settings.js";
import { createProviderSettings } from "./provider-settings.js";
import { createLocalModels } from "./local-models.js";
import { createDisbandSettings } from "./disband-settings.js";
import { initReleaseCheck } from "./release-check.js";

export function createSystemSettings({ dialog, service, invoke, onProvidersSaved, restart }) {
  const modal = bindStudioDialog(dialog);
  const buttons = [...dialog.querySelectorAll("[data-settings-tab]")];
  const pages = [...dialog.querySelectorAll("[data-settings-page]")];
  const visited = new Set();
  if (service.isNative && !service.host) initReleaseCheck(dialog, invoke, {restart, setPending, later:modal.close});
  let active = "models";
  let orbitMissing = false;
  function setPending(value) {
    modal.setPending(value);
    buttons.forEach(button => { button.disabled = value; });
  }
  const devices = createDeviceSettingsController({dialog,service,setPending});
  const stems = createDisbandSettings({dialog,invoke,setPending});
  const local = createLocalModels({dialog,invoke});
  const providers = createProviderSettings({dialog,invoke,setPending,onSaved:onProvidersSaved});
  function activate(next) {
    if (modal.pending) return;
    if (active === "stems" && next !== active) { stems.reset(); visited.delete(active); }
    if (active === "local" && next !== active) { local.stop(); visited.delete(active); }
    if (active !== next) dialog.querySelector(".settings-content").scrollTop=0;
    active = next;
    for (const button of buttons) {
      if (button.dataset.settingsTab === next) button.setAttribute("aria-current","page");
      else button.removeAttribute("aria-current");
    }
    for (const page of pages) page.hidden = page.dataset.settingsPage !== next;
    if (visited.has(next)) return;
    visited.add(next);
    if (next === "devices") void devices.load();
    if (next === "stems") void stems.load();
    if (next === "local") void local.load();
    if (next === "models" && !orbitMissing) void providers.load();
  }
  dialog.querySelector(".settings-nav").addEventListener("keydown", event=>{
    const i=buttons.indexOf(event.target);
    if (i<0 || modal.pending) return;
    const index={ArrowDown:i+1,ArrowRight:i+1,ArrowUp:i-1,ArrowLeft:i-1,Home:0,End:buttons.length-1}[event.key];
    if (!Number.isInteger(index)) return;
    event.preventDefault();
    buttons[(index+buttons.length)%buttons.length].focus();
  });
  buttons.forEach(button => button.addEventListener("click", () => activate(button.dataset.settingsTab)));
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    visited.clear();
    local.stop();
    devices.reset();
    providers.reset();
    stems.reset();
  });
  return { setOrbitMissing(missing) {
    if (orbitMissing === missing) return;
    orbitMissing = missing;
    dialog.querySelector("#settings-provider-form").hidden = missing;
    dialog.querySelector("#orbit-settings-note").hidden = !missing;
    visited.delete("models");
    if (missing) providers.reset();
    else if (dialog.open && active === "models") activate(active);
  }, open(trigger) {
    if (trigger?.hasAttribute("data-update")) active = "general";
    if (modal.show({trigger,focus:buttons.find(button => button.dataset.settingsTab === active)})) activate(active);
  } };
}
