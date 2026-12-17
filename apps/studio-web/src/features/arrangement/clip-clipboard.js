import { phraseText } from "../../shared/note-transfer.js";

const clipType = "application/x-reidom-clip-id";

function clipText(group) {
  const notes = [];
  for (const clip of group) {
    for (const note of clip.notes) {
      const start = Math.max(note.start_beats, clip.start_beats);
      const end = Math.min(note.start_beats + note.duration_beats, clip.start_beats + clip.duration_beats);
      if (end > start) notes.push({...note, offset_beats:start, duration_beats:end-start});
    }
  }
  if (!notes.length) return JSON.stringify(group);
  return phraseText(notes.sort((a,b)=>a.offset_beats-b.offset_beats));
}

export function copyClipGroup(project, ids) {
  const selected = new Set(ids);
  const lanes = new Map(project.tracks.map((track, index) => [track.track_id, index]));
  const clips = project.clips.filter(clip => selected.has(clip.clip_id));
  if (!clips.length || clips.length !== selected.size) return null;
  const firstBeat = Math.min(...clips.map(clip => clip.start_beats));
  const firstLane = Math.min(...clips.map(clip => lanes.get(clip.track_id)));
  return clips.map(clip => ({
    laneOffset: lanes.get(clip.track_id) - firstLane,
    name: clip.name,
    start_beats: clip.start_beats - firstBeat,
    duration_beats: clip.duration_beats,
    notes: clip.notes.map(({ pitch, velocity, channel = 1, start_beats, duration_beats, performance, split_id }) => ({
      ...(split_id ? {split_id} : {}),
      ...(performance ? {performance} : {}),
      pitch, velocity, channel, start_beats: start_beats - firstBeat, duration_beats,
    })),
  }));
}

export function placeClipGroup(group, tracks, trackId, beat) {
  const lane = tracks.findIndex(track => track.track_id === trackId);
  if (lane < 0) throw new Error("请先选择粘贴目标轨道");
  if (group.some(clip => !tracks[lane + clip.laneOffset])) throw new Error("目标下方没有足够的轨道");
  if (group.some(clip => clip.notes.some(note => note.start_beats + beat < 0))) {
    throw new Error("片段包含裁切前的音符，请将粘贴位置向后移动");
  }
  return group.map(({ laneOffset, notes, ...clip }) => ({
    ...clip,
    track_id: tracks[lane + laneOffset].track_id,
    start_beats: clip.start_beats + beat,
    notes: notes.map(note => ({ ...note, start_beats: note.start_beats + beat })),
  }));
}

export function createClipClipboard({ getProject, getTarget, getSelection, execute, manual, notify, report, confirmOverwrite }) {
  let group = null;
  let clipboardText = null;
  let transferId = null;
  let pendingCut = false;
  return {
    hasContent: () => Boolean(group),
    matches: data => clipboardText !== null && (!transferId || data.getData(clipType) === transferId) &&
      data.getData("text/plain").replaceAll("\r\n","\n") === clipboardText,
    async run(action, options = {}) {
      if ((!manual() && action !== "copy") || pendingCut) return;
      const project = getProject();
      if (action === "paste") {
        if (!group) { report("还没有复制片段"); return; }
        const pasteGroup = group;
        const { trackId, beat, overwrite } = { ...getTarget(), ...options };
        if (overwrite && !await confirmOverwrite?.()) return;
        if (!manual()) return;
        if (await execute("clips.paste", () => {
          const current = getProject();
          if (overwrite && (current.project_id !== project.project_id || current.revision !== project.revision ||
              current.editing?.edit_epoch !== project.editing?.edit_epoch))
            throw new Error("作品已变化，请重新确认覆盖");
          return { clips:placeClipGroup(pasteGroup,current.tracks,trackId,beat), ...(overwrite ? {overwrite:true} : {}) };
        }, { quiet: true })) notify(overwrite ? "已覆盖粘贴片段" : "片段已粘贴");
        return;
      }
      const ids = options.clipIds ?? getSelection();
      const copied = copyClipGroup(project, ids);
      if (!copied) { report("请先选择要操作的片段"); return; }
      const text = clipText(copied);
      const id = options.transfer ? crypto.randomUUID() : null;
      if (options.transfer) {
        options.transfer.setData("text/plain",text);
        options.transfer.setData(clipType,id);
      }
      else if (globalThis.navigator?.clipboard?.writeText) {
        pendingCut = true;
        try { await navigator.clipboard.writeText(text); }
        catch (error) { report(error.message); return; }
        finally { pendingCut = false; }
        if (action === "cut" && !manual()) return;
      }
      if (action === "cut") {
        pendingCut = true;
        try {
          if (!await execute("clips.delete", () => {
            if (getProject().revision !== project.revision) throw new Error("工程已变化，请重新剪切");
            return { clip_ids: ids };
          }, { quiet: true })) return;
        } finally {
          pendingCut = false;
        }
      }
      group = copied;
      clipboardText = text;
      transferId = id;
      notify(action === "cut" ? "片段已剪切" : "片段已复制");
    },
  };
}
