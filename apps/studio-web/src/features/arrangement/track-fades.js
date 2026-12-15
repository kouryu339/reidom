export function updateTrackFades(fades, range, direction) {
  const start = Number(range?.start_beats);
  const end = Number(range?.end_beats);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end - start < 1 / 32 || end > 100000)
    throw new Error("请先在轨道空白处拖选有效的时间范围");
  const others = (fades ?? []).filter(fade => fade.start_beats !== start || fade.end_beats !== end);
  if (!direction) return others;
  if (direction !== "in" && direction !== "out") throw new Error("未知的淡入淡出方向");
  if (others.some(fade => fade.start_beats < end && fade.end_beats > start))
    throw new Error("该选区与已有淡入淡出重叠，请使用原区间或另选一段");
  return [...others, { start_beats:start, end_beats:end, direction }].sort((a,b)=>a.start_beats-b.start_beats);
}
