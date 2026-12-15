export const drumRows = [
  { pitch:36, label:"底鼓", velocity:104 },
  { pitch:38, label:"军鼓", velocity:96 },
  { pitch:42, label:"闭镲", velocity:76 },
  { pitch:46, label:"开镲", velocity:83 },
];

const step = 0.25;

export function drumStepPage(clip, beatsPerBar, requestedPage, clock, instrument) {
  const end = clip.start_beats + clip.duration_beats;
  const first = clock?.meterAt(clip.start_beats).number;
  const total = clock ? clock.meterAt(end - 1e-8).number-first+1 : Math.max(1, Math.ceil(clip.duration_beats / beatsPerBar - 1e-8));
  const page = Math.max(0, Math.min(total - 1, requestedPage));
  const from = clock ? Math.max(clip.start_beats,clock.beatAtPosition(`${first+page}.1.1`)) : clip.start_beats+beatsPerBar*page;
  const until = Math.min(end,clock ? clock.beatAtPosition(`${first+page+1}.1.1`) : from+beatsPerBar);
  const steps = Array.from({ length:Math.max(0, Math.ceil((until - from) / step - 1e-8)) },
    (_, index) => ({ index, beat:from + index * step, duration:Math.min(step, until - (from + index * step)) }));
  const rows = (instrument === "starter.snare" ? drumRows.filter(row => row.pitch === 38) : drumRows).map(row => ({
    ...row,
    cells:steps.map(cell => ({ ...cell, ids:[] })),
  }));
  const byPitch = new Map(rows.map(row => [row.pitch, row.cells]));
  for (const note of clip.notes) {
    const index = Math.round((note.start_beats - from) / step);
    const cell = byPitch.get(note.pitch)?.[index];
    if (cell && Math.abs(note.start_beats - cell.beat) < 1e-6) cell.ids.push(note.note_id);
  }
  return { page, total, rows };
}

export function drumStepCommand(clip, row, cell) {
  if (cell.ids.length) return ["notes.delete", { note_ids:cell.ids }];
  if (cell.duration < 1 / 32) return null;
  return ["notes.add", { clip_id:clip.clip_id, pitch:row.pitch, velocity:row.velocity,
    channel:10, start_beats:cell.beat, duration_beats:cell.duration }];
}
