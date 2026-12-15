import { materialLabel } from "./music-material.js";

function referenceDialog(title, trigger) {
  if (document.querySelector("dialog[open]")) return null;
  const dialog = document.createElement("dialog");
  dialog.className = "music-reference-dialog";
  dialog.setAttribute("aria-labelledby", "music-reference-title");
  dialog.innerHTML = `<header class="music-draft-heading"><h2 id="music-reference-title"></h2>
    <button type="button" data-close>关闭</button></header><div data-body></div>
    <footer><output data-status role="status"></output><div data-actions></div></footer>`;
  const q = selector => dialog.querySelector(selector);
  q("h2").textContent = title;
  q("[data-close]").onclick = () => dialog.close();
  dialog.addEventListener("close", () => {
    dialog.remove(); if (trigger?.isConnected) trigger.focus();
  }, { once: true });
  const button = (text, handler, primary = false) => {
    const item = document.createElement("button");
    item.type = "button"; item.textContent = text; item.onclick = handler;
    if (primary) item.className = "music-primary";
    q("[data-actions]").append(item); return item;
  };
  return { dialog, body: q("[data-body]"), status: message => { q("[data-status]").textContent = message; }, button,
    open() { document.body.append(dialog); dialog.showModal(); } };
}

export function chooseMusicReference({ project, target, trigger, apply }) {
  const ui = referenceDialog("选择要引用的音乐", trigger);
  if (!ui) return;
  const selectedTracks = new Set(target.trackIds), selectedClips = new Set(target.clipIds);
  const groups = document.createElement("div");
  groups.className = "music-reference-choices";
  const add = (parent, label, checked, onChange) => {
    const row = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox"; box.checked = checked;
    box.onchange = () => { onChange(box.checked); submit.disabled = !(selectedTracks.size || selectedClips.size); };
    row.append(box, document.createTextNode(label)); parent.append(row);
    return box;
  };
  const byTrack = new Map();
  for (const clip of project.clips) {
    if (!byTrack.has(clip.track_id)) byTrack.set(clip.track_id, []);
    byTrack.get(clip.track_id).push(clip);
  }
  let submit;
  for (const track of project.tracks) {
    const list = document.createElement("fieldset");
    const legend = document.createElement("legend");
    legend.textContent = track.name || "轨道";
    list.append(legend);
    const children = [];
    add(list, "全部片段", selectedTracks.has(track.track_id), active => {
      if (active) selectedTracks.add(track.track_id); else selectedTracks.delete(track.track_id);
      for (const [box, id] of children) {
        if (active) selectedClips.delete(id);
        box.checked = active || selectedClips.has(id);
        box.disabled = active;
      }
    });
    for (const clip of byTrack.get(track.track_id) || []) {
      const box = add(list, clip.name || "MIDI 片段", selectedTracks.has(track.track_id) || selectedClips.has(clip.clip_id),
        active => { if (active) selectedClips.add(clip.clip_id); else selectedClips.delete(clip.clip_id); });
      box.disabled = selectedTracks.has(track.track_id);
      children.push([box, clip.clip_id]);
    }
    groups.append(list);
  }
  ui.body.append(groups);
  submit = ui.button("生成提示词", () => {
    try {
      apply({ trackIds: [...selectedTracks], clipIds: [...selectedClips], range: target.range });
      ui.dialog.close();
    } catch (error) { ui.status(error.message); }
  }, true);
  submit.disabled = !(selectedTracks.size || selectedClips.size);
  ui.open();
  submit.focus();
  return ui.dialog;
}

export function reviewMusicReference({ material, changed, audition, trigger, refresh }) {
  const ui = referenceDialog("工程引用", trigger);
  if (!ui) return;
  const name = document.createElement("strong");
  name.textContent = materialLabel(material);
  const list = document.createElement("ul");
  for (const clip of material.clips) {
    const row = document.createElement("li");
    row.textContent = `${clip.name} · ${clip.notes.length} 个音符`;
    list.append(row);
  }
  if (!material.clips.length) {
    const row = document.createElement("li");
    row.textContent = "所选轨道在这个范围内没有片段"; list.append(row);
  }
  ui.body.append(name, list);
  let playing = false;
  const play = ui.button("循环试听", async () => {
    if (playing) { playing = false; audition.stop(); play.textContent = "循环试听"; return; }
    playing = true; play.textContent = "停止试听";
    try { await audition.play(material); }
    catch (error) {
      if (!ui.dialog.open) return;
      playing = false; play.textContent = "循环试听"; ui.status(error.message);
    }
  });
  play.disabled = !material.clips.some(clip => clip.notes.length);
  if (changed) {
    ui.status("源素材已变化，请刷新引用或移除后重新选择");
    ui.button("刷新引用", () => {
      try { refresh(); ui.dialog.close(); } catch (error) { ui.status(error.message); }
    }, true);
  }
  ui.dialog.addEventListener("close", () => audition.stop(), { once: true });
  ui.open();
  return ui.dialog;
}
