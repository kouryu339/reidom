export function fitOverlay({ viewport, anchor, width, height, side = "below", align = "start", gap = 6, inset = 8 }) {
  const left = viewport.left + inset, right = viewport.right - inset;
  const top = viewport.top + inset, bottom = viewport.bottom - inset;
  const above = Math.max(0, Math.min(bottom, anchor.top - gap) - top);
  const below = Math.max(0, bottom - Math.max(top, anchor.bottom + gap));
  const preferred = side === "above" ? above : below;
  const other = side === "above" ? below : above;
  const useAbove = preferred >= height || preferred >= other ? side === "above" : side !== "above";
  const maximum = useAbove ? above : below;
  const maxHeight = Math.max(1, maximum || bottom - top);
  const heightOnScreen = Math.min(height, maxHeight);
  const desiredLeft = align === "end" ? anchor.right - width : anchor.left;
  const desiredTop = useAbove ? anchor.top - gap - heightOnScreen : anchor.bottom + gap;
  return {
    left: Math.max(left, Math.min(desiredLeft, right - width)),
    top: Math.max(top, Math.min(desiredTop, bottom - heightOnScreen)),
    maxHeight,
  };
}
