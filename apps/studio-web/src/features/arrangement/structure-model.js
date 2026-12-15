export function upsertStructure(items, item, sections, maxName = 80) {
  if (
    !item.name.trim() ||
    item.name.length > maxName ||
    !Number.isFinite(item.start_beats) ||
    item.start_beats < 0 ||
    item.start_beats > 100000
  )
    throw new Error("填写名称和有效的开始位置");
  if (
    sections &&
    (!Number.isFinite(item.duration_beats) ||
      item.duration_beats < 0.03125 ||
      item.start_beats + item.duration_beats > 100000)
  )
    throw new Error("长度至少为 1/32 拍，结束位置不能超过时间轴上限");
  const next = [
    ...items.filter((existing) => existing.id !== item.id),
    item,
  ].sort((a, b) => a.start_beats - b.start_beats);
  if (next.length > 256) throw new Error("此栏最多保留 256 项");
  if (
    sections &&
    next.some(
      (entry, index) =>
        index > 0 &&
        entry.start_beats <
          next[index - 1].start_beats + next[index - 1].duration_beats - 1e-9,
    )
  )
    throw new Error("时间范围重叠，请调整位置或长度；已有音乐不会被覆盖");
  return next;
}

export function markerAtDirection(markers, beat, direction) {
  const ordered = [...markers].sort((a, b) => a.start_beats - b.start_beats);
  return direction > 0
    ? ordered.find((marker) => marker.start_beats > beat + 1e-6)
    : ordered.reverse().find((marker) => marker.start_beats < beat - 1e-6);
}
