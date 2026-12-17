import { createPracticeLauncher } from "./practice-launcher.js";
import { captureReference, makeDraft, materialLabel, materialPrompt, musicMessage, referenceChanged } from "./music-material.js";
import { createMusicAudition } from "./music-audition.js";
import { openMusicDraft } from "./music-draft-dialog.js";
import { chooseMusicReference, reviewMusicReference } from "./music-reference-dialog.js";

import { t } from "../../shared/i18n.js";

export function createMusicInput({ conversation, getProject, getPlayhead, getRange, reveal, report, canAttach = () => true }) {
  const audition = createMusicAudition();
  const chips = document.createElement("div");
  chips.className = "music-chips";
  chips.setAttribute("aria-label", "音乐素材");
  conversation.setTray(chips);
  let entries = [], pending = null, currentProjectId = null, opened = null;
  const promptRanges = new Map();
  const removeGeneratedPrompt = key => {
    const previous = promptRanges.get(key);
    if (previous && typeof conversation.draft === "string" && conversation.draft.includes(previous)) {
      conversation.draft = conversation.draft.replace(previous, "").trim();
    }
    promptRanges.delete(key);
  };
  function pushPrompt(message, key) {
    const text = typeof conversation.draft === "string" ? conversation.draft : "";
    conversation.draft = [text.trimEnd(), message].filter(Boolean).join("\n\n");
    promptRanges.set(key, message);
  }
  const practice = createPracticeLauncher({ getProject, getPlayhead, getRange, report, attach(material) {
    if (!canAttach()) throw Error(t("withoutOrbitAttach"));
    store(material); focusComposer();
  } });
  function stateSync(project) {
    const previous = currentProjectId;
    currentProjectId = project.project_id;
    if (previous !== null && previous !== currentProjectId) {
      for (const entry of entries) removeGeneratedPrompt(entry.id);
      practice.contextChanged();
      entries = []; pending = null; audition.stop();
      if (opened?.open) opened.close();
    }
    if (previous !== currentProjectId || entries.some(entry => entry.checkedRevision !== project.revision)) {
      for (const entry of entries) {
        entry.stale = referenceChanged(entry.material, project);
        entry.checkedRevision = project.revision;
      }
      render();
    }
  }
  function render() {
    chips.hidden = !entries.length;
    chips.replaceChildren(...entries.map(entry => {
      const item = document.createElement("div");
      item.className = "music-chip";
      const show = document.createElement("button");
      show.type = "button"; show.textContent = materialLabel(entry.material) + (entry.stale ? " · 已变化" : "");
      show.title = show.textContent;
      show.onclick = () => {
        if (entry.material.source === "draft") { draw(entry, show); return; }
        opened = reviewMusicReference({ material: entry.material, changed: entry.stale, audition, trigger: show, refresh() {
          const next = captureReference(getProject(), entry.material.target);
          store(next, entry);
          if (promptRanges.has(entry.id)) {
            const original = promptRanges.get(entry.id);
            if (conversation.draft?.includes(original)) {
              removeGeneratedPrompt(entry.id); pushPrompt(materialPrompt(next), entry.id);
            }
          }
        } });
      };
      const remove = document.createElement("button");
      remove.type = "button"; remove.setAttribute("aria-label", `移除${materialLabel(entry.material)}`);
      remove.innerHTML = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
      remove.onclick = () => { removeGeneratedPrompt(entry.id); entries = entries.filter(item => item !== entry); render(); };
      item.append(show, remove); return item;
    }));
  }
  function store(material, previous) {
    if (!previous && entries.length >= 4) throw new Error("一条消息最多加入 4 份音乐素材");
    const entry = { id: previous?.id ?? crypto.randomUUID(), material: structuredClone(material),
      checkedRevision: getProject().revision, stale: false };
    const next = previous ? entries.map(item => item === previous ? entry : item) : [...entries, entry];
    musicMessage("", next.map(item => item.material)); // Fail before modifying a draft.
    entries = next; reveal(); render();
    return entry;
  }
  function focusComposer() { queueMicrotask(() => conversation.focusComposer()); }
  function addReference(target) {
    const material = captureReference(getProject(), target);
    const entry = store(material);
    pushPrompt(materialPrompt(material), entry.id);
    focusComposer();
  }
  function reference(target, options = {}) {
    if (!canAttach()) return reveal();
    const project = getProject();
    if (options.choose) {
      opened = chooseMusicReference({ project, target, trigger: options.trigger, apply(selection) {
        if (getProject().project_id !== project.project_id || getProject().revision !== project.revision)
          throw new Error("作品内容已变化，请按 Esc 关闭后重新选择");
        addReference(selection);
      } });
      return;
    }
    addReference(target);
  }
  function draw(previous, button) {
    const project = getProject();
    if (project.project_id === "empty") { report("请先打开一个作品"); return; }
    opened = openMusicDraft({
      initial: previous?.material ?? makeDraft(project, getPlayhead()), audition, trigger: button,
      isCurrent: () => getProject().project_id === project.project_id,
      onAttached: focusComposer,
      attach(material) {
        const entry = store(material, previous);
        if (!previous && !conversation.draft?.trim()) pushPrompt("请根据这段音乐草稿继续编曲。", entry.id);
      },
    });
  }
  conversation.addEventListener("agent-conversation-send", ({ detail }) => {
    if (pending?.id !== detail.clientMessageId) return;
    if (detail.result?.accepted) {
      const sent = pending.entries;
      entries = entries.filter(item => !sent.includes(item));
      for (const item of sent) if (!entries.some(entry => entry.id === item.id)) promptRanges.delete(item.id);
      render();
    }
    pending = null;
  });
  const prepareSend = (content, id, boundProjectId) => {
    if (!entries.length) return content;
    const project = getProject();
    if (boundProjectId !== project.project_id) throw new Error("聊天正在切换到当前作品，请稍后发送");
    stateSync(project);
    if (entries.some(item => item.stale)) throw new Error("请先刷新或移除已变化的音乐素材");
    const result = musicMessage(content, entries.map(item => item.material));
    pending = { id, entries };
    return result;
  };
  window.addEventListener("pagehide", () => audition.dispose(), { once: true });
  stateSync(getProject()); render();
  return { stateSync, reference, prepareSend, openDraft: practice.open };
}
