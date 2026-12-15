const roots = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const intervals = {major: [0,2,4,5,7,9,11], minor: [0,2,3,5,7,8,10]};
export const keyOptions = roots.flatMap(root => [
  {value: `${root} major`, label: `${root} 大调`},
  {value: `${root} minor`, label: `${root} 小调`},
]);

export function keyDefinition(key) {
  const [root, mode, extra] = String(key ?? "").split(" ");
  const tonic = roots.indexOf(root);
  if (tonic < 0 || extra !== undefined || !Object.hasOwn(intervals,mode)) return null;
  return { tonic, mode, degrees: intervals[mode] };
}

export function scalePitchClasses(key) {
  const definition = keyDefinition(key);
  return definition ? new Set(definition.degrees.map(interval => (definition.tonic + interval) % 12)) : null;
}

export function referenceNotes(clips, tracks, activeTrackId, boundStart, boundEnd) {
  const names = new Map(tracks.map(track => [track.track_id, track.name || track.track_id]));
  const notes = [], sources = new Set();
  for (const clip of clips) {
    if (clip.track_id === activeTrackId || !names.has(clip.track_id)) continue;
    const start = Math.max(boundStart, clip.start_beats);
    const end = Math.min(boundEnd, clip.start_beats + clip.duration_beats);
    if (end <= start) continue;
    for (const note of clip.notes || []) {
      const noteStart = Math.max(start,note.start_beats), noteEnd = Math.min(end,note.start_beats+note.duration_beats);
      if (noteEnd <= noteStart) continue;
      notes.push({pitch:note.pitch, start:noteStart, end:noteEnd});
      sources.add(names.get(clip.track_id));
    }
  }
  return {notes, sources: [...sources]};
}
