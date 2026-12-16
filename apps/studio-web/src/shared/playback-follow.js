// Page at the right edge, leaving context before the playhead. A user
// scrolling away during ordinary playback keeps control until the next crossing.
export function followStart(beat, previous, start, span) {
  if (!(span > 0) || !Number.isFinite(beat)) return;
  const edge = start + span * 0.9;
  if (beat >= start && beat < edge) return;
  const seek = previous === undefined || beat < previous || beat - previous > 1;
  if (!seek && !(previous < edge && beat >= edge)) return;
  return Math.max(0, beat - span * 0.18);
}
