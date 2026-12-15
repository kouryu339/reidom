import {phraseText,readPhrase} from "../../shared/note-transfer.js";
export function copyNotePhrase(notes, selectedIds) {
  const ids = new Set(selectedIds);
  const selected = notes.filter(note => ids.has(note.note_id));
  if (!selected.length) return [];
  if (selected.length > 4096) throw new Error("一次最多复制 4096 个音符。");
  const origin = Math.min(...selected.map(note => note.start_beats));
  return selected.map(note => ({
    offset_beats: note.start_beats - origin,
    duration_beats: note.duration_beats,
    pitch: note.pitch,
    velocity: note.velocity,
    channel: note.channel ?? 1,
    ...(note.performance ? {performance:note.performance} : {}),
  }));
}

export function pasteNotePhrase(phrase, clip, cursorBeat) {
  const end = clip.start_beats + clip.duration_beats;
  const start = cursorBeat >= clip.start_beats && cursorBeat < end ? cursorBeat : clip.start_beats;
  const notes = phrase.map(({offset_beats, ...note}) => ({...note, start_beats:start+offset_beats}));
  if (notes.some(note => note.start_beats + note.duration_beats > end + 1e-8))
    throw new Error("目标片段剩余空间不足。请移动播放头或先延长片段。");
  return {clip_id:clip.clip_id, notes};
}

export function createNoteClipboard({getProject,getClipId,selectedIds,getCursorBeat,execute,manual,report,notify = () => {}}) {
  let phrase = [];
  let pendingCut = false;
  async function clipboardAction(action, transfer) {
    try {
      if ((!manual() && action !== "copy") || pendingCut) return;
      const project = getProject();
      const clip = project.clips.find(item => item.clip_id === getClipId());
      if (!clip) {report("请先打开目标片段。");return;}
      if (action === "paste") {
        const beat = getCursorBeat();
        const copied = transfer ?? (globalThis.navigator?.clipboard?.readText ? readPhrase(await navigator.clipboard.readText()) : phrase);
        if (!copied?.length) {report("请先复制音符。");return;}
        if (await execute("notes.paste", () => {
          const target = getProject().clips.find(item => item.clip_id === clip.clip_id);
          if (!manual() || getProject().project_id!==project.project_id || getClipId()!==clip.clip_id || !target) throw new Error("粘贴目标已变化");
          return pasteNotePhrase(copied,target,beat);
        }, {quiet:true})) notify(`已粘贴 ${copied.length} 个音符`);
        return;
      }
      const ids = new Set(selectedIds());
      const selected = (clip.notes || []).filter(note => ids.has(note.note_id));
      const copied = copyNotePhrase(selected,ids);
      if (!copied.length) {report("请先选择要操作的音符。");return;}
      if (transfer?.setData) transfer.setData("text/plain",phraseText(copied));
      else if (globalThis.navigator?.clipboard?.writeText) await navigator.clipboard.writeText(phraseText(copied));
      if (action === "cut") {
        pendingCut = true;
        try {
          if (!await execute("notes.delete", () => {
            if (getProject().project_id !== project.project_id || getProject().revision !== project.revision) throw new Error("工程已变化，请重新剪切");
            return {note_ids:selected.map(note=>note.note_id)};
          }, {quiet:true})) return;
        } finally {
          pendingCut = false;
        }
      }
      phrase = copied;
      notify(`已${action === "cut" ? "剪切" : "复制"} ${phrase.length} 个音符`);
    } catch (error) {report(error.message || String(error));}
  }
  return Object.assign(clipboardAction, { hasContent: () => phrase.length > 0 || Boolean(globalThis.navigator?.clipboard?.readText) });
}
