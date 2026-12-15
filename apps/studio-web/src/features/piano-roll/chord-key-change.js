import { keyDefinition } from "./pitch-guides.js";
import { MIN_NOTE_BEATS } from "./note-writing.js";

const wrap = pitch => ((pitch % 12) + 12) % 12;
const noteEdit = note => ({
  note_id:note.note_id, start_beats:note.start_beats, duration_beats:note.duration_beats, velocity:note.velocity,
});

export function moveChordToKey(groups, sourceKey, targetKey) {
  const from = keyDefinition(sourceKey), to = keyDefinition(targetKey);
  if (!from || !to) throw new Error("请选择原调和目标调");
  if (sourceKey === targetKey) throw new Error("原调与目标调相同，请换一个目标调");
  const tonicShift = wrap(to.tonic - from.tonic + 6) - 6;
  const edits = [];
  let comparison;
  for (const { start, end, notes } of groups) {
    const changes = notes.map(note => {
      const degree = from.degrees.indexOf(wrap(note.pitch - from.tonic));
      if (degree < 0) throw new Error("所选和弦含原调之外的音，请调整选区或原调");
      const pitch = note.pitch + tonicShift + to.degrees[degree] - from.degrees[degree];
      if (pitch < 0 || pitch > 127) throw new Error("目标音高超出 MIDI 范围，请先调整音区");
      return { ...noteEdit(note), pitch };
    });
    edits.push(...changes);
    comparison ??= { start, end:Math.max(end,...notes.map(note=>note.start_beats + note.duration_beats)), notes, changes };
  }
  return { edits, groupCount:groups.length, comparison, detail:"只改变所选和弦的音高；不改变全曲调性" };
}

export function addDominantTransition(groups, targetKey, fraction, allNotes) {
  const key = keyDefinition(targetKey);
  if (!key) throw new Error("请选择目标调");
  if (groups.length !== 2) throw new Error("请选中前后两组和弦，后一组应是目标调的主和弦");
  const [previous, target] = groups;
  const relative = new Set(target.notes.map(note => wrap(note.pitch - key.tonic)));
  if (relative.size !== 3 || ![0, key.mode === "major" ? 4 : 3, 7].every(pitch => relative.has(pitch)))
    throw new Error("后一组不是目标调的主三和弦，请调整选区或目标调");
  const end = target.start;
  const start = end - (end - previous.start) * fraction;
  if (end > previous.end + 1e-8 || end - start < MIN_NOTE_BEATS)
    throw new Error("两组和弦需要连续，且前一组要有足够时值");
  const release = previous.notes.filter(note => note.start_beats + note.duration_beats > start);
  const released = new Set(release.map(note => note.note_id));
  if (!release.length || release.some(note => start - note.start_beats < MIN_NOTE_BEATS))
    throw new Error("前一组和弦太短，无法留出过渡");
  if (allNotes.some(note => !released.has(note.note_id) && note.start_beats < end - 1e-8 &&
      note.start_beats + note.duration_beats > start + 1e-8))
    throw new Error("过渡区间有未选中的音符，请缩短过渡或重新选择");
  const channels = new Set(release.map(note => note.channel ?? 1));
  if (channels.size !== 1 || channels.has(10)) throw new Error("请选择同一旋律声道的和弦");
  const floor = Math.min(...release.map(note => note.pitch));
  const dominant = wrap(key.tonic + 7);
  let root = floor + wrap(dominant - floor + 6) - 6;
  if (root < 0) root += 12;
  if (root + 10 > 127) root -= 12;
  const velocity = Math.round(release.reduce((sum,note) => sum + note.velocity, 0) / release.length);
  const additions = [0,4,7,10].map(interval => ({
    pitch:root + interval, start_beats:start, duration_beats:end - start, velocity, channel:[...channels][0],
  }));
  const edits = release.map(note => ({ ...noteEdit(note), duration_beats:start - note.start_beats }));
  const right = Math.max(...target.notes.map(note => note.start_beats + note.duration_beats));
  return {
    edits, additions, groupCount:2, detail:"属七和弦接入目标主和弦",
    comparison:{ start:previous.start, end:right, notes:[...previous.notes, ...target.notes], changes:edits, additions },
  };
}
