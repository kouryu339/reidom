import { locale, t, setLocale, onLocaleChange } from "../../shared/i18n.js";

// Keep the title bar in the existing menu row; only empty space accepts window drags.
const copy = {
  "[data-create-project]":"create", "[data-open-recent]":"recent",
  "#empty-import-midi":"importMidi",
  ".skip-link":"skip", ".brand-copy span":"studio",
  "#open-project":"import", "#save-project":"save", "#import-midi":"addMidi",
  "#open-midi-project":"openMidi", "#mock-midi":"demo", "#export-midi":"midi",
  "#export-wav":"wav", "#export-project-file":"export",
  "#panic-transport":"panic", "#shortcut-reference":"keys", "#project-edit-history":"history",
  "#new-project":"create", "#command-palette span":"actions", "#open-recent-projects":"openRecent",
  "#view-library":"projectLibrary", "#view-master":"master",
  '[data-menu-command="undo"]':"undo", '[data-menu-command="redo"]':"redo",
  ".transport-readout > span":"position",
  ".song-timing div:nth-child(2) dt":"meter", "#master-meter span":"master"
};
export function initDesktopChrome({win, report}) {
  const languages = document.querySelectorAll("#ui-language,#studio-language");
  const controls = document.querySelector(".window-controls");
  const buttons = [...controls.querySelectorAll("button")];
  let maximized = false, resizeRequest = 0;
  function translate() {
    document.documentElement.lang = locale();
    for (const [selector,key] of Object.entries(copy)) {
      const node = document.querySelector(selector);
      if (node) node.textContent = t(key);
    }
    for (const node of document.querySelectorAll("[data-chrome-label]")) node.textContent = t(node.dataset.chromeLabel);
    for (const node of document.querySelectorAll("[data-i18n-title]")) node.title = t(node.dataset.i18nTitle);
    for (const node of document.querySelectorAll("[data-i18n-aria-label]")) node.setAttribute("aria-label", t(node.dataset.i18nAriaLabel));
    document.querySelector(".menu-items").setAttribute("aria-label",t("applicationMenu"));
    const settings = document.querySelector("#system-settings");
    document.querySelector(".settings-close").setAttribute("aria-label",t("close"));
    settings.title = t("systemSettings");
    settings.setAttribute("aria-label", settings.title);
    const agent = document.querySelector("#connect-agent");
    agent.title = t("agent");
    agent.setAttribute("aria-label", agent.title);
    document.querySelector("#import-midi").title=t("addMidiHint");
    for (const [selector,key] of [["#undo-command","undo"],["#redo-command","redo"],
      ['[data-transport="rewind"]',"rewind"],['[data-transport="loop"]',"loop"],['[data-transport="metronome"]',"metro"]]) {
      const el=document.querySelector(selector); el.title=t(key); el.setAttribute("aria-label",el.title);
    }
    for(const select of languages){
      select.value = locale(); select.title = t("language"); select.setAttribute("aria-label",select.title);
    }
    controls.setAttribute("aria-label",t("window"));
    for (const b of buttons) {
      b.title = t(b.dataset.window === "max" && maximized ? "restore" : b.dataset.window);
      b.setAttribute("aria-label", b.title);
    }
    controls.dataset.maximized = String(maximized);
  }
  for(const select of languages)select.onchange = () => setLocale(select.value);
  translate(); onLocaleChange(translate);
  if (!win) return;
  controls.hidden = false;
  async function sync() {
    const seq = ++resizeRequest;
    const value = await win.isMaximized();
    if (seq === resizeRequest && maximized !== value) { maximized = value; translate(); }
  }
  const fail = e => report(t("windowError") + ": " + String(e));
  for (const b of buttons) b.onclick = async () => {
    try {
      if (b.dataset.window === "min") await win.minimize();
      if (b.dataset.window === "max") { await win.toggleMaximize(); await sync(); }
      if (b.dataset.window === "close") await win.close();
    } catch (e) { fail(e); }
  };
  void sync().catch(fail);
  void win.onResized(() => void sync().catch(fail)).then(off =>
    window.addEventListener("pagehide", off, {once:true})).catch(fail);
}
