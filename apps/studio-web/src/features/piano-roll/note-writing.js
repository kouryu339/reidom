import { MIN_NOTE_BEATS, magneticDelta, isDragLength, noteLength, parseBeatLength } from "../../shared/note-time.js";
export { MIN_NOTE_BEATS };

export function createNoteWritingPreferences(storage) {
  const key = "reidom.roll-writing";
  const validLength = value => value==="grid" || isDragLength(value) || (typeof value==="string" && parseBeatLength(value)!==null);
  let value = { snap: true, length: "grid" };
  try {
    storage ??= globalThis.localStorage;
    const saved = JSON.parse(storage?.getItem(key) ?? "null");
    if (saved) {
      if (typeof saved.snap === "boolean") value.snap = saved.snap;
      if (validLength(saved.length)) value.length = saved.length;
    }
  } catch { /* Unavailable or corrupt preferences do not block writing. */ }
  return {
    get value() { return value; },
    update(changes) {
      value = { ...value, ...changes };
      try { storage?.setItem(key, JSON.stringify(value)); } catch { /* Session values still work. */ }
    },
  };
}

export function noteGridLayout(height, requestedPitches = 33) {
  const top = 26;
  const velocityHeight = height >= 154 ? Math.min(52, Math.max(28, height * 0.17)) : 0;
  const rollHeight = height - top - 14 - velocityHeight - (velocityHeight ? 8 : 0);
  const pitchCount = Math.max(8, Math.min(requestedPitches, Math.floor(rollHeight / 8)));
  return { top, rollHeight, pitchCount, velocityHeight, velocityTop: top + rollHeight + 13 };
}

// Keep hit testing on the real beat interval. Inset only the drawing so
// adjacent notes reveal the grid between them instead of looking tied.
export function noteDisplaySpan(note, { left, rollWidth, visibleStartBeat, visibleEndBeat, visibleDuration }) {
  const end = note.start_beats + note.duration_beats;
  if (end <= visibleStartBeat || note.start_beats >= visibleEndBeat) return null;
  const toX = beat => left + (beat - visibleStartBeat) / visibleDuration * rollWidth;
  const x = toX(Math.max(note.start_beats,visibleStartBeat));
  const width = toX(Math.min(end,visibleEndBeat)) - x;
  const endsHere = end <= visibleEndBeat;
  const inset = Math.min(2.5, width * 0.18);
  const leading = note.start_beats >= visibleStartBeat ? inset : 0;
  return { x, width, endsHere, paintX:x + leading, paintWidth:width - leading - (endsHere ? inset : 0) };
}

export function notePlacement(clip, beat, length, grid, snap) {
  const end = clip.start_beats + clip.duration_beats;
  if (!Number.isFinite(beat) || beat < clip.start_beats || beat >= end || clip.duration_beats < MIN_NOTE_BEATS) return null;
  const last = end - MIN_NOTE_BEATS;
  let start = beat;
  if (snap) {
    const firstTick = Math.ceil(clip.start_beats / grid - 1e-8);
    const lastTick = Math.floor(last / grid + 1e-8);
    if (firstTick <= lastTick) start = Math.min(lastTick, Math.max(firstTick, Math.round(beat / grid))) * grid;
  }
  start = Math.max(clip.start_beats,Math.min(start,last));
  return { start_beats: start, duration_beats: Math.max(MIN_NOTE_BEATS, Math.min(noteLength(length,grid), end - start)) };
}

// Also enforced by the JUCE engine (NoteEditBounds.h). Keep one shared delta
// across the selection rather than quantizing or clipping each note separately.
export function noteEditBounds(clip, selectedIds) {
  const ids = new Set(selectedIds);
  let firstMove = -100000, lastMove = 100000, shortestResize = -100000, longestResize = 100000;
  let down = -127, up = 127;
  for (const note of clip.notes) {
    if (!ids.has(note.note_id)) continue;
    const room = clip.start_beats + clip.duration_beats - note.start_beats - note.duration_beats;
    firstMove = Math.max(firstMove, Math.min(0, clip.start_beats - note.start_beats));
    lastMove = Math.min(lastMove, Math.max(0, room));
    shortestResize = Math.max(shortestResize, Math.min(0, MIN_NOTE_BEATS - note.duration_beats));
    longestResize = Math.min(longestResize, Math.max(0, room));
    down = Math.max(down, -note.pitch);
    up = Math.min(up, 127 - note.pitch);
  }
  return { firstMove, lastMove, shortestResize, longestResize, down, up };
}

export function noteGestureDelta(interaction, point, free) {
  const { start, metrics, bounds, grid, type } = interaction;
  const raw = (point.x - start.x) / metrics.rollWidth * metrics.visibleDuration;
  const anchor = (interaction.hit?.start_beats ?? 0) + (type === "note-resize" ? interaction.hit?.duration_beats ?? 0 : 0);
  const beats = magneticDelta(anchor, raw, grid, metrics.rollWidth / metrics.visibleDuration, free);
  if (type === "note-resize") {
    return { delta_beats: Math.min(bounds.longestResize, Math.max(bounds.shortestResize, beats)) };
  }
  const pitch = -Math.round((point.y - start.y) / (metrics.rollHeight / metrics.pitchSpan));
  return {
    delta_beats: Math.min(bounds.lastMove, Math.max(bounds.firstMove, beats)),
    delta_pitch: Math.min(bounds.up, Math.max(bounds.down, pitch)),
  };
}
