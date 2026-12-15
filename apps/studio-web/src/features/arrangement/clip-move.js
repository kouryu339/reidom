export function createClipMovePlan(project, clipIds, anchorId) {
  const selected = new Set(clipIds);
  const lanes = project.tracks.map(track => track.track_id);
  const laneIndices = new Map(lanes.map((id, index) => [id, index]));
  const clips = [];
  let earliest = Infinity, firstLane = Infinity, lastLane = -1;
  for (const clip of project.clips) {
    if (!selected.has(clip.clip_id)) continue;
    const lane = laneIndices.get(clip.track_id);
    if (lane === undefined) return null;
    clips.push({ clip, lane });
    firstLane = Math.min(firstLane, lane);
    lastLane = Math.max(lastLane, lane);
    earliest = Math.min(earliest, clip.start_beats);
    for (const note of clip.notes) earliest = Math.min(earliest, note.start_beats);
  }
  const anchor = clips.find(item => item.clip.clip_id === anchorId);
  if (!anchor || clips.length !== selected.size) return null;
  return { clips, lanes, laneIndices, anchor, earliest, firstLane, lastLane };
}

export function resolveClipDrop(plan, trackId, delta) {
  const lane = plan.laneIndices.get(trackId);
  if (lane === undefined || !Number.isFinite(delta)) return null;
  const shift = lane - plan.anchor.lane;
  if (plan.firstLane + shift < 0 || plan.lastLane + shift >= plan.lanes.length) return null;
  return { shift, trackId, delta: Math.max(-plan.earliest, delta) };
}

export function clipEdgeBounds(clip, type, delta) {
  const minimum = 1 / 32;
  if (type === "trim-start") {
    const end = clip.start_beats + clip.duration_beats;
    const start = Math.max(0, Math.min(end - minimum, clip.start_beats + delta));
    return { start, duration: end - start, delta: start - clip.start_beats };
  }
  const duration = Math.max(minimum, clip.duration_beats + delta);
  return { start: clip.start_beats, duration, delta: duration - clip.duration_beats };
}
