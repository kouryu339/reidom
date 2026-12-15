import { t, locale, onLocaleChange } from "../../shared/i18n.js";

export function createProjectLibrary({ root: panel, service, current, open, create, save, importFile }) {
  const host = document.createElement("section");
  host.className = "project-library";
  host.innerHTML = `
    <button class="project-switcher" type="button" aria-expanded="false" aria-controls="project-dock">
      <span class="project-current-name">我的作品</span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
    </button>
    <span class="project-save-state" role="status" data-state="local">本机项目</span>`;
  panel.classList.add("project-library-panel");
  panel.innerHTML = `
      <header><h2>最近作品</h2><button type="button" data-new>新建作品</button></header>
      <input type="search" aria-label="搜索作品名称" placeholder="搜索作品名称">
      <p class="project-library-error" role="alert" hidden></p>
      <div class="project-library-list" role="group" aria-label="最近保存的作品"></div>
      <footer><button type="button" data-import>导入工程文件</button><button type="button" data-save>立即保存</button></footer>`;
  document.querySelector("#workspace-title").before(host);
  const trigger = host.querySelector(".project-switcher");
  const list = panel.querySelector(".project-library-list");
  const error = panel.querySelector(".project-library-error");
  const search = panel.querySelector("input");
  let items = [], busy = false, loading = false, displayedProject;
  let generation, listedGeneration, retryAt = 0, statusKey = "local";
  function report(message) { error.textContent = message; error.hidden = !message; }
  function renderList() {
    displayedProject = current()?.project_id;
    const focusedId = document.activeElement?.dataset?.libraryId;
    list.replaceChildren();
    list.setAttribute("aria-busy", String(loading));
    if (loading && !items.length) { list.textContent = t("loading"); return; }
    if (!error.hidden && !items.length) return;
    const query = search.value.trim().toLocaleLowerCase();
    const matches = items.filter(item => (item.name || "").toLocaleLowerCase().includes(query));
    for (const item of matches) {
      const button = document.createElement("button");
      button.type = "button"; button.className = "project-library-item";
      button.dataset.libraryId = item.id;
      const active = item.id === displayedProject;
      button.setAttribute("aria-current", String(active));
      button.disabled = busy || active;
      const title = document.createElement("strong"); title.textContent = item.name || t("untitled");
      const meta = document.createElement("span");
      meta.textContent = `${active ? t("current") + " · " : ""}${item.track_count} ${t(item.track_count === 1 ? "track" : "tracks")} · ${new Date(item.updated_at).toLocaleString(locale(), {month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"})}`;
      button.append(title, meta);
      button.onclick = () => run(async () => {
        const opened = await open(item.id);
        if (opened && !panel.hidden && document.activeElement === document.body)
          search.focus({ preventScroll:true });
      });
      list.append(button);
      if (item.id === focusedId && !button.disabled) button.focus({preventScroll:true});
    }
    if (!matches.length) { const p = document.createElement("p"); p.textContent = t(query ? "noMatch" : "empty"); list.append(p); }
  }
  async function run(operation) {
    if (busy) return;
    busy = true; report(""); renderList();
    panel.querySelectorAll("footer button, [data-new]").forEach(button => button.disabled = true);
    try { await operation(); } catch (e) { report(e.message || t("failure")); }
    finally { busy = false; panel.querySelectorAll("footer button, [data-new]").forEach(button => button.disabled = false); renderList(); }
  }
  async function show() {
    search.focus({ preventScroll:true });
    if (!busy) await refresh();
  }
  async function refresh() {
    if (loading) return;
    const startedAt = generation;
    loading = true; report("");
    if (!items.length) renderList();
    try {
      items = await service().listProjects();
      listedGeneration = startedAt;
      retryAt = 0;
    } catch (e) {
      retryAt = Date.now() + 2500;
      report(t("readError") + ": " + e.message);
    } finally {
      loading = false;
      renderList();
    }
  }
  search.oninput = renderList;
  panel.querySelector("[data-new]").onclick = () => void create();
  panel.querySelector("[data-import]").onclick = importFile;
  panel.querySelector("[data-save]").onclick = () => run(async () => { await save(); await refresh(); });
  function translate() {
    panel.querySelector("h2").textContent=t("recent");
    for (const [selector,key] of [["[data-new]","create"],["[data-import]","import"],["[data-save]","saveNow"]])
      panel.querySelector(selector).textContent=t(key);
    search.placeholder=t("search"); search.setAttribute("aria-label",t("search"));
    list.setAttribute("aria-label",t("recent"));
    host.querySelector(".project-save-state").textContent=t(statusKey);
    if (!panel.hidden) renderList();
  }
  onLocaleChange(translate); translate();
  return {
    show, trigger, refresh,
    observe(next) {
      if (!Number.isSafeInteger(next)) return;
      generation = next;
      if (!panel.hidden && !busy && !loading && generation !== listedGeneration && Date.now() >= retryAt)
        void refresh();
    },
    render() {
      host.querySelector(".project-current-name").textContent = current()?.name || t("mine");
      if (!panel.hidden && displayedProject !== current()?.project_id) renderList();
    },
    status(key, failed = false) { statusKey = key; const label = host.querySelector(".project-save-state"); label.textContent = t(key); label.dataset.state = key; label.dataset.failed = String(failed); },
  };
}
