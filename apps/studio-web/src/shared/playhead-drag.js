// A time ruler has a separate gesture from note/clip editing. Preview locally
// while captured; commit the final value once, never from pointermove.
export function bindPlayheadDrag(surface, { begin, preview, commit, cancel }) {
  let active;
  function position(event, drag) {
    const raw = (event.clientX-drag.x)/drag.pixels + (drag.offset || 0);
    const moved = drag.moved ||= Math.abs(event.clientX-drag.startX) >= 3;
    const value = !moved && !event.altKey && drag.snap ? drag.snap(raw) : raw;
    return Math.min(drag.max,Math.max(drag.min ?? 0,value));
  }
  function finish(event, apply) {
    if (!active || active.pointerId !== event.pointerId) return;
    const drag = active;
    active = undefined;
    delete surface.dataset.seeking;
    if (surface.hasPointerCapture?.(drag.pointerId)) surface.releasePointerCapture(drag.pointerId);
    if (!apply) return cancel(drag);
    event.preventDefault();
    const beat = position(event,drag);
    preview(beat,drag);
    commit(beat,drag);
  }
  surface.addEventListener("pointerdown", event => {
    if (active || event.button!==0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const range = begin(event);
    if (!range || !(range.pixels>0) || !Number.isFinite(range.max)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    active = { ...range, pointerId:event.pointerId, startX:event.clientX, moved:false };
    surface.setPointerCapture(event.pointerId);
    surface.dataset.seeking = "";
    preview(position(event,active),active);
  }, true);
  surface.addEventListener("pointermove", event => {
    if (!active || active.pointerId!==event.pointerId) return;
    event.preventDefault();
    preview(position(event,active),active);
  });
  surface.addEventListener("pointerup",event => finish(event,true));
  surface.addEventListener("pointercancel",event => finish(event,false));
  surface.addEventListener("lostpointercapture",event => finish(event,false));
  return () => { if (active) finish({pointerId:active.pointerId},false); };
}
