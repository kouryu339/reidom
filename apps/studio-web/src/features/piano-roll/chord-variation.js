import { MIN_NOTE_BEATS } from "./note-writing.js";
import { moveChordToKey, addDominantTransition } from "./chord-key-change.js";

export const chordSpacing = {
  arpeggio: [["0.125", "1/32 音符"], ["0.25", "1/16 音符"], ["0.5", "1/8 音符"]],
  strum: [["0.03125", "紧 · 1/32 拍"], ["0.0625", "适中 · 1/16 拍"], ["0.125", "松 · 1/8 拍"]],
  suspension: [["0.25","四分之一处"],["0.5","中点"],["0.75","四分之三处"]],
  transition: [["0.25","末尾 1/4"],["0.5","末尾 1/2"]],
};

function chordGroups(clip, ids) {
  const chosen = new Set(ids);
  const end = clip.start_beats + clip.duration_beats;
  const selected = clip.notes.filter(note => chosen.has(note.note_id));
  if (selected.length !== chosen.size) throw new Error("选区已变化，请重新选择音符");
  if (selected.length < 2 || selected.length > 256) throw new Error("请选择 2 到 256 个音符");
  const active = selected.filter(note => note.start_beats >= clip.start_beats && note.start_beats < end);
  if (active.length !== selected.length) throw new Error("选区包含片段边界外的音符");
  const sorted = active.sort((a, b) => a.start_beats - b.start_beats || a.pitch - b.pitch || a.note_id.localeCompare(b.note_id));
  const groups = [];
  for (const note of sorted) {
    const last = groups.at(-1);
    if (!last || note.start_beats - last[0].start_beats > 1 / 64) groups.push([note]);
    else last.push(note);
  }
  return groups.map((notes, index) => ({
    notes,
    start: notes[0].start_beats,
    end: Math.min(end, groups[index + 1]?.[0].start_beats ?? end,
      Math.max(...notes.map(note => note.start_beats + note.duration_beats))),
  })).filter(group => new Set(group.notes.map(note => note.pitch)).size > 1);
}

function seededRandom(seed) {
  let value = seed >>> 0;
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value / 4294967296;
  };
}

export function buildChordVariation(clip, ids, { kind, direction, spacing, variation, seed, sourceKey, targetKey }) {
  if (kind === "key-change") {
    const groups = chordGroups(clip,ids);
    if (!groups.length) throw new Error("请选中至少一组同时发声、音高不同的和弦音符");
    if (groups.some(group => group.notes.some(note => note.start_beats + note.duration_beats > clip.start_beats + clip.duration_beats + 1e-8)))
      throw new Error("选区包含越过片段末尾的音符，请先调整片段边界");
    return moveChordToKey(groups, sourceKey, targetKey);
  }
  if (!Object.hasOwn(chordSpacing, kind) || !chordSpacing[kind].some(([value]) => Number(value) === spacing) ||
      (["arpeggio","strum"].includes(kind) && !["up", "down", "alternate"].includes(direction)) ||
      (variation && (!Number.isInteger(seed) || seed < 0 || seed > 4294967295)))
    throw new Error("请选择有效的方式、间距和变化种子");
  const groups = chordGroups(clip, ids);
  if (!groups.length) throw new Error("请选中至少一组同时发声、音高不同的和弦音符");
  if (kind === "transition") return addDominantTransition(groups, targetKey, spacing, clip.notes);
  if (kind === "suspension") return buildSuspension(groups, spacing);
  const random = seededRandom(seed);
  const edits = [];
  let fitted = false;
  let comparison;
  groups.forEach(({ notes, start, end }, groupIndex) => {
    const ascending = direction === "up" || (direction === "alternate" && groupIndex % 2 === 0);
    const ordered = [...notes].sort((a, b) =>
      (ascending ? a.pitch - b.pitch : b.pitch - a.pitch) || a.note_id.localeCompare(b.note_id));
    const maximumSpacing = (end - start - MIN_NOTE_BEATS) / (ordered.length - 1);
    if (maximumSpacing < (kind === "arpeggio" ? MIN_NOTE_BEATS : 0.001))
      throw new Error("和弦太短，无法容纳所选音符；请先延长时值");
    const step = Math.min(spacing, maximumSpacing);
    fitted ||= step < spacing;
    const jitter = variation ? Math.min(step * 0.18,
      Math.max(0, (step - (kind === "arpeggio" ? MIN_NOTE_BEATS : 0.001)) / 2),
      Math.max(0, (end - start - MIN_NOTE_BEATS - step * (notes.length - 1)))) : 0;
    const positions = ordered.map((_, index) =>
      start + index * step + (index ? (random() * 2 - 1) * jitter : 0));
    const changes = ordered.map((note, index) => {
      const at = positions[index];
      const limit = kind === "arpeggio" ? positions[index + 1] ?? end : end;
      const gate = kind === "arpeggio" ? (limit - at) * 0.87 : limit - at;
      const velocity = Math.max(1, Math.min(127, note.velocity +
        (variation ? Math.floor(random() * 15) - 7 : 0)));
      return { note_id: note.note_id, start_beats: at,
        duration_beats: Math.max(MIN_NOTE_BEATS, Math.min(gate, note.duration_beats)),
        velocity };
    });
    edits.push(...changes);
    comparison ??= { start, end, notes, changes };
  });
  return { edits, groupCount: groups.length, fitted, comparison };
}

function buildSuspension(groups, fraction) {
  const edits = [], additions = [];
  let comparison;
  for (const { notes, start, end } of groups) {
    const root = Math.min(...notes.map(note => note.pitch));
    const intervals = new Set(notes.map(note => (note.pitch - root) % 12));
    const third = intervals.has(4) ? 4 : 3;
    if (intervals.size !== 3 || !intervals.has(7) || !intervals.has(third))
      throw new Error("挂留解决只用于根音在最低声部的大／小三和弦");
    const resolution = start + (end - start) * fraction;
    const changes = [], inserted = [];
    for (const note of notes) {
      if ((note.pitch - root) % 12 !== third) continue;
      const noteEnd = Math.min(end, note.start_beats + note.duration_beats);
      if (resolution - note.start_beats < MIN_NOTE_BEATS || noteEnd - resolution < MIN_NOTE_BEATS ||
          note.pitch + (5 - third) > 127) throw new Error("三度声部留不出挂留与解决的时值");
      changes.push({note_id:note.note_id,start_beats:resolution,duration_beats:noteEnd-resolution,velocity:note.velocity});
      inserted.push({pitch:note.pitch + 5 - third,start_beats:note.start_beats,duration_beats:resolution-note.start_beats,
        velocity:note.velocity,channel:note.channel ?? 1});
    }
    edits.push(...changes);
    additions.push(...inserted);
    comparison ??= { start,end,notes,changes,additions:inserted };
  }
  return { edits, additions, groupCount:groups.length,fitted:false,comparison, detail:"四度挂留后回到原三度" };
}
