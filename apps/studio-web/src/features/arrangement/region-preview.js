// Use the timeline scale, not a percentage of clip width: resizing the
// container must reveal/crop notes without visually stretching their timing.
export function regionPreviewBars(clip, pixelsPerBeat) {
  const clipStart = Number(clip.start_beats ?? 0);
  const notes = (clip.notes || []).filter((note) =>
    Number(note.start_beats ?? 0) + Number(note.duration_beats ?? 0.25) > clipStart,
  );
  if (!notes.length) return "";
  let minPitch = Infinity, maxPitch = -Infinity;
  for (const note of notes) {
    const pitch = Number(note.pitch ?? 60);
    minPitch = Math.min(minPitch, pitch);
    maxPitch = Math.max(maxPitch, pitch);
  }
  const pitchSpan = Math.max(1, maxPitch - minPitch);
  // A single path keeps dense clips cheap without truncating the tail.
  // Set the SVG width independently of the clip so resizing only crops it.
  const dense = notes.length > 96;
  let extent = 1;
  const bars = notes.map((note) => {
    const left = (Number(note.start_beats ?? 0) - clipStart) * pixelsPerBeat;
    const width = Number(note.duration_beats ?? 0.25) * pixelsPerBeat;
    const bottom = 5 + ((Number(note.pitch ?? 60) - minPitch) / pitchSpan) * 82;
    if (dense) {
      const length = Math.max(2, width);
      extent = Math.max(extent, Math.ceil(left + length));
      return `M${left.toFixed(3)} ${(95-bottom).toFixed(1)}h${length.toFixed(3)}`;
    }
    return `<b style="left:${left.toFixed(3)}px;bottom:${bottom.toFixed(1)}%;width:${width.toFixed(3)}px;height:2px"></b>`;
  }).join("");
  if (!dense) return bars;
  return `<svg width="${extent}" height="100%" viewBox="0 0 ${extent} 100" preserveAspectRatio="none"><path vector-effect="non-scaling-stroke" stroke-width="4" fill="none" d="${bars}"/></svg>`;
}
