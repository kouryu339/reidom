export function createClipMovePreview(grid, plan, pixelsPerBeat) {
  const sources = new Map([...grid.querySelectorAll(".clip[data-clip-id]")]
    .map(element => [element.dataset.clipId, element]));
  const lanes = new Map([...grid.querySelectorAll(".clip-lane")]
    .map(element => [element.dataset.trackId, element]));
  const items = plan.clips.map(({ clip, lane }) => {
    const ghost = document.createElement("span");
    ghost.className = "clip clip-move-preview";
    ghost.setAttribute("aria-hidden", "true");
    ghost.style.width = `${Math.max(12, clip.duration_beats * pixelsPerBeat)}px`;
    const name = document.createElement("span");
    name.textContent = clip.name || "片段";
    ghost.append(name);
    return { clip, lane, ghost, source: sources.get(clip.clip_id) };
  });
  return {
    render(drop) {
      grid.dataset.clipDrop = drop ? "ready" : "blocked";
      for (const { clip, lane, ghost, source } of items) {
        source?.classList.toggle("clip-move-source", Boolean(drop));
        if (!drop) { ghost.remove(); continue; }
        ghost.style.left = `${(clip.start_beats + drop.delta) * pixelsPerBeat}px`;
        const target = lanes.get(plan.lanes[lane + drop.shift]);
        if (target && ghost.parentElement !== target) target.append(ghost);
      }
    },
    clear() {
      delete grid.dataset.clipDrop;
      for (const { ghost, source } of items) {
        ghost.remove();
        source?.classList.remove("clip-move-source");
      }
    },
  };
}
