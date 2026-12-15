export function resolveEditCommand(action, { noteIds, clipIds, clips, grid, playhead, velocity }) {
  const direction = action === "nudge-left" ? -1 : action === "nudge-right" ? 1 : 0;
  if (noteIds.length) {
    const selection = { note_ids: noteIds };
    if (direction) return ["notes.move", { ...selection, delta_beats: direction * grid }];
    const steps = { "transpose-down": -12, "transpose-up": 12, "transpose-semitone-down": -1, "transpose-semitone-up": 1 };
    if (Object.hasOwn(steps, action)) return ["notes.transpose", { ...selection, semitones: steps[action] }];
    if (action === "duplicate") return ["notes.duplicate", { ...selection, delta_beats: grid }];
    if (action === "quantize") return ["notes.quantize", { ...selection, grid_beats: grid }];
    if (action === "delete") return ["notes.delete", selection];
    if (action === "velocity-up" || action === "velocity-down") {
      return ["notes.velocity", { ...selection, velocity: velocity(action === "velocity-up" ? 8 : -8) }];
    }
    return null;
  }
  if (!clipIds.length) return null;
  const selection = { clip_ids: clipIds };
  if (direction) return ["clips.move", { ...selection, delta_beats: direction * grid }];
  if (action === "delete") return ["clips.delete", selection];
  if (action === "split") return ["clips.split", { ...selection, at_beats: playhead }];
  if (action === "duplicate") {
    const group = clips.filter(clip => clipIds.includes(clip.clip_id));
    if (!group.length) return null;
    const start = Math.min(...group.map(clip => clip.start_beats));
    const end = Math.max(...group.map(clip => clip.start_beats + clip.duration_beats));
    return ["clips.duplicate", { ...selection, delta_beats: end - start }];
  }
  return null;
}
