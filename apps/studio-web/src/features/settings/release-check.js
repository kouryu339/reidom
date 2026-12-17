import { getVersion } from "@tauri-apps/api/app";
import { locale, onLocaleChange, t } from "../../shared/i18n.js";

const preference = "reidom.checkAtStartup";

export function initReleaseCheck(dialog, invoke, {restart, setPending, later}) {
  const panel = dialog.querySelector("#release-check");
  const gear = document.querySelector("#system-settings");
  const general = dialog.querySelector('[data-settings-tab="general"]');
  const auto = panel.querySelector("input");
  const download = panel.querySelector("[data-download]");
  const install = panel.querySelector("[data-prepare]");
  const rollback = panel.querySelector("[data-rollback]");
  const restartButton = panel.querySelector("[data-restart]");
  const defer = panel.querySelector("[data-later]");
  let restarting = false;
  const installPref = "reidom.installStable";
  let portable, ready, detail, preparing = false;
  try { download.checked = localStorage.getItem(installPref) === "on"; } catch {}
  const check = panel.querySelector("[data-check]");
  const releases = panel.querySelector("[data-releases]");
  const message = panel.querySelector('[role="status"]');
  const version = panel.querySelector("[data-version]");
  let result, error, busy = false;
  panel.hidden = false;
  try { auto.checked = localStorage.getItem(preference) !== "off"; } catch { auto.checked = false; }

  function render() {
    check.hidden = Boolean(ready);
    check.disabled = busy || preparing || Boolean(ready);
    restartButton.hidden = defer.hidden = !ready;
    restartButton.disabled = defer.disabled = restarting;
    auto.disabled = restarting;
    check.textContent = t(busy ? "checkingRelease" : "checkRelease");
    const available = !ready && Boolean(result?.update_available);
    panel.querySelector("[data-auto-install]").hidden = !portable?.supported;
    download.disabled = !auto.checked || preparing || restarting;
    install.hidden = !portable?.supported || !available || result.prerelease;
    rollback.hidden = !portable?.previous || Boolean(ready);
    rollback.textContent = t("rollbackRelease") + " v" + portable?.previous;
    install.disabled = rollback.disabled = busy || preparing;
    for (const button of [gear, general]) button.toggleAttribute("data-update", available || Boolean(ready));
    releases.hidden = Boolean(ready) || (!result && !error);
    message.toggleAttribute("data-error", Boolean(error));
    if (restarting) message.textContent = t("restarting");
    else if (ready && error) message.textContent = [t(error),detail].filter(Boolean).join(" ");
    else if (preparing) message.textContent = t("preparingRelease");
    else if (ready) message.textContent = t("releaseReady") + " v" + ready;
    else if (error === "prepareFailed") message.textContent = t(error) + " " + detail;
    else if (error) {
      message.textContent = t(error) + (error === "releaseOpenFailed" ? " https://github.com/kouryu339/reidom/releases" : "");
    } else if (result) {
      const time = new Date(result.checked_at * 1000).toLocaleString(locale(), {dateStyle:"short", timeStyle:"short"});
      message.textContent = [t(available ? "releaseNew" : "releaseCurrent"),
        t(result.prerelease ? "releasePreview" : "releaseStable") + " v" + result.latest, time].join(" · ");
    } else message.textContent = "";
  }

  async function refresh(manual) {
    if (busy || ready || preparing) return;
    busy = true;
    error = null;
    render();
    try {
      const next = await invoke("check_update", { manual });
      if (!next?.latest) throw new Error("Missing release");
      result = next;
      version.textContent = "v" + result.current;
    } catch { error = "releaseFailure"; }
    finally { busy = false; render(); }
  }
  async function prepare(target) {
    if (busy || preparing || ready) return;
    preparing = true;
    error = null;
    render();
    try {
      ready = await invoke("prepare_update", {target});
      if (target === "rollback") {
        download.checked = false;
        localStorage.removeItem(installPref);
      }
    } catch (e) { error = "prepareFailed"; detail = String(e); }
    finally { preparing = false; render(); }
  }
  install.onclick = () => void prepare(result.latest);
  defer.onclick = later;
  restartButton.onclick = async () => {
    if (!ready || restarting) return;
    restarting = true;
    error = detail = null;
    setPending(true);
    render();
    try {
      error = await restart();
      if (!error) return;
    } catch (cause) {
      error = String(cause) === "Close the practice room first" ? "restartPractice" : "restartFailed";
      if (error === "restartFailed") detail = String(cause);
    }
    restarting = false;
    setPending(false);
    render();
    restartButton.focus();
  };
  rollback.onclick = () => void prepare("rollback");
  download.onchange = () => {
    try { localStorage.setItem(installPref, download.checked ? "on" : "off"); }
    catch { download.checked = false; error = "releasePrefFailed"; render(); return; }
    if (download.checked && !install.hidden) void prepare(result.latest);
  };
  auto.onchange = () => {
    render();
    try { localStorage.setItem(preference, auto.checked ? "on" : "off"); }
    catch { error = "releasePrefFailed"; render(); return; }
    if (auto.checked) void refresh(false);
  };
  releases.onclick = async () => {
    try { await invoke("open_releases"); }
    catch { error = "releaseOpenFailed"; render(); }
  };
  check.onclick = () => void refresh(true);
  onLocaleChange(render);
  render();
  getVersion().then(value => { if (!result) version.textContent = "v" + value; }).catch(() => {});
  invoke("portable_status").then(value => { portable = value; }).catch(() => {}).finally(async () => {
    render();
    if (auto.checked) await refresh(false);
    if (auto.checked && download.checked && !install.hidden && !error) await prepare(result.latest);
  });
}
