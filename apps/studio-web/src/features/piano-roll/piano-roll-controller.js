import { followStart } from "../../shared/playback-follow.js";
import { isDragLength } from "../../shared/note-time.js";
import { locale } from "../../shared/i18n.js";
import { keyOptions, referenceNotes, scalePitchClasses } from "./pitch-guides.js";
import { noteDisplaySpan, noteEditBounds, noteGestureDelta, noteGridLayout, notePlacement } from "./note-writing.js";
import { projectTimeline } from "../../shared/musical-time.js";
import { bindPlayheadDrag } from "../../shared/playhead-drag.js";

const selectionInk = "#165479";
const selectionPulseMs = 180;
const modifiesSelection = event => event.ctrlKey || event.metaKey || event.shiftKey;

export function createPianoRollController({
  state,
  elements,
  grid = () => Number(elements.gridSelect.value || 0.25),
  timeline,
  executeCommand,
  getClip,
  noteWriting,
  canEdit,
  getProjectEndBeat,
  getTransportBeat = () => 0,
  playheadDrag,
  getSelectedNoteIds,
  audition: playNote = () => {},
  helpers,
}) {
  const el = elements;
  const ctx = el.canvas.getContext("2d");
  const executeProjectCommand = executeCommand;
  const projectNotes = () => {
    const clip = getClip();
    if (!clip) return [];
    const trackIndex = Math.max(0, state.project.tracks.findIndex(track => track.track_id === clip.track_id));
    return clip.notes.map(note => ({ ...note, track_id: clip.track_id, clip_id: clip.clip_id, trackIndex }));
  };
  const projectEndBeat = getProjectEndBeat;
  const selectedNoteIds = getSelectedNoteIds;
  const { clamp, noteName, roundRect, trackColor } = helpers;
  const linkButton = document.querySelector('[data-view="link"]');
  let linked = false;
  function setLinked(value) {
    linked = Boolean(timeline && value);
    linkButton?.setAttribute("aria-pressed", String(linked));
  }
  function panTo(beat) {
    if (linked) timeline.pan(beat);
    else state.view.scrollBeat=beat;
  }
  const keySelect = document.querySelector("#roll-key");
  const scaleButton = document.querySelector("#roll-scale");
  const referenceButton = document.querySelector("#roll-reference");
  const rangeWarning = document.querySelector("#roll-range-warning");
  const trackKeys = id => state.project.tracks.find(track => track.track_id === id)?.playable_keys;
  let showScale = false, showReferences = false;
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  let activeKey, keyRelease;
  function audition(track, pitch, velocity) {
    playNote(track, pitch, velocity);
    clearTimeout(keyRelease);
    activeKey = pitch;
    renderPianoRoll();
    keyRelease = setTimeout(() => {
      activeKey = null;
      if (state.editorOpen) renderPianoRoll();
    }, 150);
  }
  let lastSelection = new Set();
  const pulses = new Map();
  let pulseFrame = 0;
  let renderedPitchCount = state.view.visiblePitches, pendingFocus;
  let cachedClips, cachedTracks, referenceClip, references;
  keySelect.append(...keyOptions.map(({value,label}) => new Option(label,value)));
  keySelect.onchange = async () => {
    await executeProjectCommand("song.set_structure", {key_signature:keySelect.value}, {quiet:true});
    renderPianoRoll();
  };
  scaleButton.onclick = () => {showScale = !showScale; renderPianoRoll();};
  referenceButton.onclick = () => {showReferences = !showReferences; renderPianoRoll();};
  const cancelSeek = playheadDrag ? bindPlayheadDrag(el.canvas,{
    ...playheadDrag,
    begin(event) {
      const metrics = state.rollMetrics;
      const clip = getClip();
      if (!clip || state.interaction || !metrics || !isRulerPoint(canvasPoint(event))) return;
      cancelPendingClearSelection();
      const { left,rollWidth,visibleDuration,visibleStartBeat,visibleEndBeat } = metrics;
      const step = grid();
      return { x:el.canvas.getBoundingClientRect().left + left, pixels:rollWidth/visibleDuration,
        offset:visibleStartBeat,min:visibleStartBeat,max:visibleEndBeat,snap:beat=>Math.round(beat/step)*step,
        projectId:state.project.project_id,clipId:clip.clip_id };
    },
  }) : null;

  function runViewAction(action) {
    if (action === "link") setLinked(!linked);
    if (action === "fit") {
      setLinked(false);
      fitClipView();
    }
    if (action === "zoom-in") {
      zoomPianoRoll(1.35);
    }
    if (action === "zoom-out") {
      zoomPianoRoll(1 / 1.35);
    }
    clampViewToProject();
    renderPianoRoll();
  }

  function fitClipView(opening, rollWidth) {
    const clip = getClip();
    if (!clip) return;
    const length = Math.max(8, projectEndBeat());
    const padded = Math.max(4, clip.duration_beats * 1.14);
    // Limit initial density to roughly 16 px per sixteenth. Explicit Fit
    // remains an overview, regardless of the duration of the clip.
    const limit = opening ? clamp(Math.floor(rollWidth / 64), 8, 24) : Infinity;
    const span = Math.min(padded, limit);
    state.view.zoomX = Math.max(1, length / span);
    const start = clip.start_beats, end = start + clip.duration_beats;
    if (clip.duration_beats <= span) {
      state.view.scrollBeat = start - (span - clip.duration_beats) / 2;
    } else {
      const cursor = getTransportBeat();
      const clicked = !state.project.transport?.playing && Number.isFinite(opening.clickedBeat);
      const anchor = clicked ? opening.clickedBeat : cursor >= start && cursor < end ? cursor : start;
      state.view.scrollBeat = clamp(anchor - span * (clicked ? 0.5 : 0.2), start, end - span);
    }
    clampViewToProject();
  }

  function handlePianoRollWheel(event) {
    if (state.project.project_id === "empty") return;
    event.preventDefault();
    if (state.interaction) return;
    if (event.ctrlKey || event.metaKey) {
      zoomPianoRoll(event.deltaY < 0 ? 1.16 : 1 / 1.16, canvasPoint(event));
    } else if (event.shiftKey || Math.abs(event.deltaX)>Math.abs(event.deltaY)) {
      const metrics = state.rollMetrics;
      const visibleDuration = metrics?.visibleDuration || Math.max(8, projectEndBeat());
      panTo((metrics?.visibleStartBeat ?? state.view.scrollBeat) + ((event.deltaX || event.deltaY) / 420) * visibleDuration);
    } else {
      state.view.pitchTop -= event.deltaY / 32;
      clampPitchView();
    }
    clampViewToProject();
    renderPianoRoll();
  }

  function zoomPianoRoll(factor, anchorPoint = null) {
    const metrics = state.rollMetrics;
    if (linked && metrics) {
      const x = anchorPoint ? clamp(anchorPoint.x-metrics.left,0,metrics.rollWidth) : metrics.rollWidth/2;
      timeline.zoom(factor,x);
      return;
    }
    const projectLength = Math.max(8, projectEndBeat());
    const oldZoom = state.view.zoomX;
    const nextZoom = clamp(oldZoom * factor, 1, maximumZoom(projectLength));
    if (!metrics || !anchorPoint) {
      state.view.zoomX = nextZoom;
      clampViewToProject();
      return;
    }
    const anchorRatio = clamp((anchorPoint.x - metrics.left) / metrics.rollWidth, 0, 1);
    const anchorBeat = metrics.visibleStartBeat + anchorRatio * metrics.visibleDuration;
    const nextDuration = projectLength / nextZoom;
    state.view.zoomX = nextZoom;
    state.view.scrollBeat = anchorBeat - anchorRatio * nextDuration;
    clampViewToProject();
  }

  function handlePianoRollPointerDown(event) {
    const clip = getClip();
    if (!clip || !state.rollMetrics || state.interaction) return;
    if (shouldIgnoreMouseFallback(event)) return;
    if (![0,1].includes(event.button) || state.project.project_id === "empty") return;
    markPointerInput(event);
    event.preventDefault();
    const point = canvasPoint(event);
    const { left, top, rollHeight, rollWidth } = state.rollMetrics;
    const rail=viewportRail(state.rollMetrics);
    if(event.button===1 || rail.contains(point)){
      if(!rail.range || rollWidth<=0)return;
      cancelPendingClearSelection();
      const m=state.rollMetrics;
      const direct=event.button===1;
      const scale=direct ? -m.visibleDuration/rollWidth : rail.range/rail.travel;
      const inside=point.x>=rail.x && point.x<=rail.x+rail.width;
      const origin=direct||inside ? m.visibleStartBeat : (point.x-left-rail.width/2)*scale;
      state.interaction={type:"pan",pointerId:event.pointerId,start:point,origin,scale,
        projectId:state.project.project_id,clipId:clip.clip_id,metrics:m};
      if(event.pointerId!==undefined) el.canvas.setPointerCapture(event.pointerId);
      el.canvas.dataset.tool="panning";
      panTo(origin);
      renderPianoRoll();
      return;
    }
    const manual = canEdit();
    const toggle = modifiesSelection(event);
    if (isRulerPoint(point)) return;
    if (point.x < left && point.y >= top && point.y < top + rollHeight) {
      if (manual && !toggle) audition(clip.track_id,pointToBeatPitch(point).pitch,90);
      return;
    }
    const velocityHit = hitTestVelocity(point);
    const hit = hitTestNote(point);
    const target = velocityHit || hit;
    if (!target && (point.x < left || point.x > left + rollWidth || point.y < top || point.y >= top + rollHeight)) return;
    el.canvas.focus?.({ preventScroll:true });
    if (manual && !toggle && hit && !velocityHit) {
      const note = projectNotes().find(note=>note.note_id===hit.note_id);
      if (note) audition(note.track_id,note.pitch,note.velocity);
    }
    cancelPendingClearSelection();
    const selectedAtStart = selectedNoteIds();
    const noteIds = target ? selectedOrHitNoteIds(target, selectedAtStart) : [];
    state.interaction = {
      type: !target ? "box-select" : toggle || !manual ? "select-note" : velocityHit ? "velocity-edit" :
        hit.edge === "end" ? "note-resize" : "note-drag",
      start: point,
      current: point,
      hit: target,
      hasMoved: false,
      toggle,
      noteIds,
      bounds: hit && !velocityHit ? noteEditBounds(clip, noteIds) : null,
      metrics: state.rollMetrics,
      grid: grid(),
      altKey: event.altKey,
      pointerId: event.pointerId,
      clipId: clip.clip_id,
      projectId: state.project.project_id,
      revision: state.project.revision,
    };
    if (event.pointerId !== undefined && el.canvas.setPointerCapture) {
      el.canvas.setPointerCapture(event.pointerId);
    }
  }

  function handlePianoRollPointerMove(event) {
    if (shouldIgnoreMouseFallback(event)) return;
    if (!state.interaction) {
      updatePianoRollCursor(event);
      return;
    }
    if (state.interaction.pointerId !== event.pointerId) return;
    markPointerInput(event);
    event.preventDefault();
    const point = canvasPoint(event);
    if(state.interaction.type==="pan"){
      const pan=state.interaction;
      if(!ownsGesture(pan))return cancelPianoRollInteraction();
      panTo(pan.origin+(point.x-pan.start.x)*pan.scale);
      renderPianoRoll();
      return;
    }
    const distance = Math.hypot(point.x - state.interaction.start.x, point.y - state.interaction.start.y);
    state.interaction.current = point;
    state.interaction.altKey = event.altKey;
    state.interaction.hasMoved = state.interaction.hasMoved || distance > 3;
    renderPianoRoll();
  }

  async function handlePianoRollPointerUp(event) {
    if (shouldIgnoreMouseFallback(event)) return;
    if (!state.interaction || state.interaction.pointerId !== event.pointerId) return;
    markPointerInput(event);
    event.preventDefault();
    const interaction = state.interaction;
    state.interaction = null;
    if (event.pointerId !== undefined && el.canvas.hasPointerCapture?.(event.pointerId)) {
      el.canvas.releasePointerCapture(event.pointerId);
    }
    if(interaction.type==="pan"){
      updatePianoRollCursor(event);
      renderPianoRoll();
      return;
    }
    if (!ownsGesture(interaction)) {
      renderPianoRoll();
      return;
    }
    const select = ids => executeProjectCommand("selection.set", () => {
      if (!ownsGesture(interaction)) throw new Error("已切换片段");
      return { note_ids: interaction.toggle ? toggleNoteIds(selectedNoteIds(), ids) : ids };
    }, { quiet:true });
    if (interaction.type === "select-note") {
      await select([interaction.hit.note_id]);
      renderPianoRoll();
      return;
    }
    if (!canEdit() && interaction.type !== "box-select") {
      renderPianoRoll();
      return;
    }
    const applyGesture = (type, properties) => executeProjectCommand(type, () => {
      if (state.project.revision !== interaction.revision || getClip()?.clip_id !== interaction.clipId)
        throw new Error("片段已变化，请重新编辑");
      return { note_ids: interaction.noteIds, ...properties };
    }, { quiet: true });

    if (interaction.type === "velocity-edit" && interaction.hit) {
      state.velocityCommandAppliedAt = Date.now();
      await applyGesture("notes.velocity", { velocity: velocityFromPoint(interaction.current, interaction.metrics) });
      renderPianoRoll();
      return;
    }

    if (!interaction.hasMoved) {
      if (interaction.hit) {
        await select([interaction.hit.note_id]);
      } else if (!interaction.toggle) {
        scheduleClearSelection();
      }
      renderPianoRoll();
      return;
    }

    if (interaction.type === "note-drag" && interaction.hit) {
      const delta = noteGestureDelta(interaction, interaction.current, !noteWriting.value.snap || event.altKey);
      if (delta.delta_beats === 0 && delta.delta_pitch === 0) {
        await select([interaction.hit.note_id]);
        renderPianoRoll();
        return;
      }
      await applyGesture("notes.move", delta);
      renderPianoRoll();
      return;
    }

    if (interaction.type === "note-resize" && interaction.hit) {
      const delta = noteGestureDelta(interaction, interaction.current, !noteWriting.value.snap || event.altKey);
      if (delta.delta_beats === 0) {
        await select([interaction.hit.note_id]);
        renderPianoRoll();
        return;
      }
      const applied = await applyGesture("notes.resize", delta);
      if (applied && isDragLength(noteWriting.value.length))
        noteWriting.update({length:"drag:" + (interaction.hit.duration_beats + delta.delta_beats)});
      renderPianoRoll();
      return;
    }

    if (interaction.type === "box-select") {
      const box = normalizedRect(interaction.start, interaction.current);
      const boxed = state.noteHitRegions
        .filter((region) => rectsIntersect(box, region))
        .map((region) => region.note_id);
      await select(boxed);
      renderPianoRoll();
      return;
    }

    renderPianoRoll();
  }

  function ownsGesture(gesture) {
    return state.editorOpen && state.project.project_id === gesture.projectId && getClip()?.clip_id === gesture.clipId;
  }

  function shouldIgnoreMouseFallback(event) {
    return event.type.startsWith("mouse") && Date.now() - state.recentPointerInputAt < 500;
  }

  function markPointerInput(event) {
    if (event.type.startsWith("pointer")) {
      state.recentPointerInputAt = Date.now();
    }
  }

  async function handlePianoRollClickFallback(event) {
    if (!canEdit() || modifiesSelection(event) || !getClip() || state.interaction || state.project.project_id === "empty") return;
    if (Date.now() - state.velocityCommandAppliedAt < 500) return;
    const point = canvasPoint(event);
    const hit = hitTestVelocity(point);
    if (!hit) return;
    event.preventDefault();
    state.velocityCommandAppliedAt = Date.now();
    await executeProjectCommand(
      "notes.velocity",
      { note_ids: selectedOrHitNoteIds(hit), velocity: velocityFromPoint(point) },
      { quiet: true },
    );
  }

  function cancelPianoRollInteraction() {
    if(state.interaction?.type==="pan")delete el.canvas.dataset.tool;
    cancelSeek?.();
    cancelPendingClearSelection();
    state.interaction = null;
    renderPianoRoll();
  }

  function scheduleClearSelection() {
    cancelPendingClearSelection();
    const owner = { projectId:state.project.project_id, clipId:getClip()?.clip_id };
    state.pendingClearSelection = window.setTimeout(() => {
      state.pendingClearSelection = null;
      if (ownsGesture(owner)) executeProjectCommand("selection.set", () => {
        if (!ownsGesture(owner)) throw new Error("已切换片段");
        return { note_ids:[] };
      }, { quiet:true });
    }, 180);
  }

  function cancelPendingClearSelection() {
    if (!state.pendingClearSelection) return;
    window.clearTimeout(state.pendingClearSelection);
    state.pendingClearSelection = null;
  }

  async function addNoteFromCanvas(event) {
    const clip = getClip();
    if (!canEdit() || modifiesSelection(event) || !clip || !state.rollMetrics) return;
    event.preventDefault();
    cancelPendingClearSelection();
    const point = canvasPoint(event);
    const { left, top, rollWidth, rollHeight } = state.rollMetrics;
    if (point.x < left || point.x >= left + rollWidth || point.y < top || point.y >= top + rollHeight || hitTestNote(point)) return;
    const position = pointToBeatPitch(point);
    const { length, snap } = noteWriting.value;
    const spacing = grid();
    const approved = await executeProjectCommand(
      "notes.add",
      () => {
        const target = getClip();
        if (target?.clip_id !== clip.clip_id) throw new Error("已切换片段");
        const placement = notePlacement(target, position.start_beats, length, spacing, snap && !event.altKey);
        if (!placement) throw new Error("请在片段范围内写入音符");
        return { clip_id: target.clip_id, pitch: position.pitch, ...placement, velocity: 96, channel: 1 };
      },
      { quiet: true },
    );
    if (approved) audition(clip.track_id,position.pitch,96);
  }

  async function selectAllNotes() {
    if (!state.editorClipId || !state.editorOpen) return;
    const noteIds = projectNotes().map(note => note.note_id);
    await executeProjectCommand("selection.set", { note_ids: noteIds, clip_ids: [] }, { quiet: true });
  }

  function renderPianoRoll() {
    state.rollMetrics = null;
    state.noteHitRegions = [];
    state.velocityHitRegions = [];
    if (!state.editorOpen || !el.canvas || el.canvas.offsetParent === null) {
      updatePlayhead();
      pulses.clear();
      if (pulseFrame) window.cancelAnimationFrame(pulseFrame);
      pulseFrame = 0;
      return;
    }
    const rect = el.canvas.getBoundingClientRect();
    if (rect.width < 96 || rect.height < 96) return;
    const dpr = window.devicePixelRatio || 1;
    const pixelWidth=Math.max(1,Math.floor(rect.width*dpr)), pixelHeight=Math.max(1,Math.floor(rect.height*dpr));
    if(el.canvas.width!==pixelWidth)el.canvas.width=pixelWidth;
    if(el.canvas.height!==pixelHeight)el.canvas.height=pixelHeight;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const width = el.canvas.width / dpr;
    const height = el.canvas.height / dpr;
    ctx.clearRect(0, 0, width, height);
    drawBackground(width, height);

    const selected = new Set(selectedNoteIds());
    const now = performance.now();
    updateSelectionPulse(selected, now);
    const allNotes = projectNotes();
    state.noteHitRegions = [];
    state.velocityHitRegions = [];

    const { top, rollHeight, pitchCount, velocityHeight, velocityTop } = noteGridLayout(height, state.view.visiblePitches);
    state.view.pitchTop += Math.floor((pitchCount - 1) / 2) - Math.floor((renderedPitchCount - 1) / 2);
    renderedPitchCount = pitchCount;
    const axis = linked ? timeline.read() : null;
    const left = axis?.left ?? 76;
    const rollWidth = width - left - 16;
    if (rollWidth < 1) return;
    if (pendingFocus) {
      fitClipView(pendingFocus, width - 76 - 16);
      pendingFocus = undefined;
      fitPitchView(allNotes, trackKeys(getClip()?.track_id), pitchCount);
    }
    const { minPitch, maxPitch, pitchSpan } = visiblePitchRange(pitchCount);
    // Linked view borrows the arrangement transform; independent zoom stays intact.
    const fullEndBeat = Math.max(8, projectEndBeat(), axis?.end || 0);
    clampViewToProject();
    const visibleDuration = axis ? rollWidth / axis.ppb : Math.max(1, fullEndBeat / state.view.zoomX);
    const visibleStartBeat = axis ? axis.scroll / axis.ppb : state.view.scrollBeat;
    const visibleEndBeat = visibleStartBeat + visibleDuration;
    state.rollMetrics = {
      left,
      top,
      rollWidth,
      rollHeight,
      velocityTop,
      velocityHeight,
      fullEndBeat,
      visibleStartBeat,
      visibleEndBeat,
      visibleDuration,
      minPitch,
      maxPitch,
      pitchSpan,
    };

    const project = state.project;
    const key = project.key_signature || "unknown";
    const keyValue = keyOptions.some(option => option.value === key) ? key : "unknown";
    if (keySelect.value !== keyValue) keySelect.value = keyValue;
    scaleButton.disabled = keyValue === "unknown";
    scaleButton.setAttribute("aria-pressed", String(showScale && !scaleButton.disabled));
    referenceButton.setAttribute("aria-pressed", String(showReferences));
    const keys = trackKeys(getClip()?.track_id);
    const silent = keys ? allNotes.filter(note => keys[note.pitch] === "0").length : 0;
    if (rangeWarning) {
      const lo = keys?.indexOf("1") ?? -1, hi = keys?.lastIndexOf("1") ?? -1;
      const limited = lo >= 0 && keys.includes("0");
      const contiguous = limited && !keys.slice(lo, hi + 1).includes("0");
      const span = contiguous ? `${noteName(lo)}–${noteName(hi)}` : "";
      const english = locale() === "en";
      const message = silent
        ? (english ? `Unplayable notes: ${silent}` : `${silent} 个音不发声`) + (span ? ` · ${span}` : "")
        : span ? (english ? `Sample range: ${span}` : `采样音域 ${span}`)
        : limited ? (english ? "Grey keys have no sample" : "灰色键无采样") : "";
      if (rangeWarning.textContent !== message) rangeWarning.textContent = message;
      rangeWarning.toggleAttribute?.("data-silent", silent > 0);
      rangeWarning.hidden = !message;
    }
    drawGrid(left, top, rollWidth, rollHeight, visibleStartBeat, visibleEndBeat, minPitch, maxPitch, grid(), showScale ? scalePitchClasses(key) : null, keys);
    const clip = getClip();
    if (clip) drawClipBounds(clip);
    if (showReferences && clip) {
      if (cachedClips !== project.clips || cachedTracks !== project.tracks || referenceClip !== clip) {
        cachedClips = project.clips; cachedTracks = project.tracks; referenceClip = clip;
        references = referenceNotes(project.clips, project.tracks, clip.track_id, clip.start_beats, clip.start_beats + clip.duration_beats);
      }
      referenceButton.title = references.sources.length ? `只读参考：${references.sources.join("、")}` : "这段时间没有其他声部";
      ctx.fillStyle = "#64877a";
      ctx.globalAlpha = 0.53;
      for (const note of references.notes) {
        if (note.end <= visibleStartBeat || note.start >= visibleEndBeat || note.pitch < minPitch || note.pitch > maxPitch) continue;
        const x = left + (Math.max(note.start,visibleStartBeat)-visibleStartBeat)/visibleDuration*rollWidth;
        const w = left + (Math.min(note.end,visibleEndBeat)-visibleStartBeat)/visibleDuration*rollWidth - x;
        const y = top + (maxPitch-note.pitch)/pitchSpan*rollHeight;
        ctx.fillRect(x,y,w,Math.max(1,rollHeight/pitchSpan-2));
      }
      ctx.globalAlpha = 1;
    } else {
      referenceButton.title = "显示其他轨道的只读参考音符";
    }

    const ink = trackColor(allNotes[0]?.trackIndex ?? 0);
    allNotes.forEach((midiNote) => {
      if (midiNote.pitch < minPitch || midiNote.pitch > maxPitch) return;
      const span = noteDisplaySpan(midiNote, state.rollMetrics);
      if (!span) return;
      const { x, width, endsHere, paintX, paintWidth } = span;
      const w = paintWidth;
      const y = top + ((maxPitch - midiNote.pitch) / pitchSpan) * rollHeight;
      const h = rollHeight / pitchSpan - 1.5;
      const radius = 2;
      ctx.fillStyle = keys?.[midiNote.pitch] === "0" ? "#b78a68" : ink;
      roundRect(ctx, paintX, y, w, h, radius);
      ctx.fill();
      if (w >= 4) {
        ctx.strokeStyle = "rgba(34,61,48,0.28)";
        ctx.lineWidth = 1;
        roundRect(ctx, paintX + 0.5, y + 0.5, w - 1, h - 1, radius);
        ctx.stroke();
      }
      if (endsHere && w >= 14 && h >= 6) {
        ctx.fillStyle = "rgba(255,255,255,0.72)";
        ctx.fillRect(paintX + w - 3, y + 2, 1, h - 4);
      }
      if (w >= 26 && h >= 8) {
        ctx.fillStyle = "#fff";
        ctx.font = `600 ${Math.min(10, h - 2)}px Cascadia Code, monospace`;
        ctx.textBaseline = "middle";
        ctx.fillText(noteName(midiNote.pitch), paintX + 5, y + h / 2, Math.max(0, w - 11));
        ctx.textBaseline = "alphabetic";
      }
      if (selected.has(midiNote.note_id)) {
        drawSelectionOutline(paintX, y, w, h, radius, pulses.get(midiNote.note_id), now);
      }
      state.noteHitRegions.push({
        note_id: midiNote.note_id,
        start_beats: midiNote.start_beats, duration_beats: midiNote.duration_beats,
        track_id: midiNote.track_id,
        clip_id: midiNote.clip_id,
        x,
        y,
        width,
        endsHere,
        height: h,
      });
    });
    drawViewportRuler();
    if (velocityHeight) drawVelocityLane(allNotes, selected, now);
    drawInteractionOverlay();
    if (el.playhead) {
      el.playhead.style.top = `${top - 6}px`;
      el.playhead.style.height = `${(velocityHeight ? velocityTop + velocityHeight : top + rollHeight) - (top - 6)}px`;
      updatePlayhead();
    }
  }

  function updatePlayhead(beat = getTransportBeat()) {
    if (!el.playhead) return;
    const metrics = state.rollMetrics;
    const visible = state.editorOpen && metrics && beat >= metrics.visibleStartBeat && beat <= metrics.visibleEndBeat;
    el.playhead.hidden = !visible;
    if (visible) {
      const x = metrics.left + (beat - metrics.visibleStartBeat) / metrics.visibleDuration * metrics.rollWidth;
      el.playhead.style.transform = `translateX(${Math.round(x)}px)`;
    }
  }

  function isRulerPoint({x,y}) {
    const { left,top,rollWidth } = state.rollMetrics;
    return y >= 0 && y < top && x >= left && x < left+rollWidth;
  }

  function updateSelectionPulse(selected, now) {
    if (reducedMotion?.matches) pulses.clear();
    else if (window.requestAnimationFrame) {
      for (const [id, start] of pulses) {
        if (!selected.has(id) || now - start >= selectionPulseMs) pulses.delete(id);
      }
      for (const id of selected) if (!lastSelection.has(id)) pulses.set(id,now);
    }
    lastSelection = selected;
    if (pulses.size && !pulseFrame) pulseFrame = window.requestAnimationFrame(() => {
      pulseFrame = 0;
      renderPianoRoll();
    });
  }

  function drawSelectionOutline(x, y, w, h, radius, started, now) {
    ctx.save();
    ctx.strokeStyle = selectionInk;
    ctx.lineWidth = 1.5;
    roundRect(ctx, x, y - 1, w, h + 2, radius + 1);
    ctx.stroke();
    if (started !== undefined) {
      const decay = (1 - (now - started) / selectionPulseMs) ** 2;
      ctx.globalAlpha = decay * 0.65;
      ctx.strokeStyle = "#3a9fce";
      const spread = 2 + (1 - decay) * 2;
      roundRect(ctx, x, y - spread, w, h + 2 * spread, radius + 1);
      ctx.stroke();
    }
    ctx.restore();
  }

  function canvasPoint(event) {
    const bounds = el.canvas.getBoundingClientRect();
    return {
      x: event.clientX - bounds.left,
      y: event.clientY - bounds.top,
    };
  }

  function drawClipBounds(clip) {
    const { left, top, rollWidth, rollHeight, visibleStartBeat, visibleDuration } = state.rollMetrics;
    const position = beat => clamp((beat - visibleStartBeat) / visibleDuration, 0, 1) * rollWidth;
    const start = position(clip.start_beats);
    const end = position(clip.start_beats + clip.duration_beats);
    ctx.fillStyle = "rgba(208, 218, 211, 0.43)";
    ctx.fillRect(left, top, start, rollHeight);
    ctx.fillRect(left + end, top, rollWidth - end, rollHeight);
    ctx.fillStyle = "#84a899";
    if (start > 0 && start < rollWidth) ctx.fillRect(left + start, top, 1, rollHeight);
    if (end > 0 && end < rollWidth) ctx.fillRect(left + end, top, 1, rollHeight);
  }

  function hitTestNote(point) {
    const region = [...state.noteHitRegions].reverse().find((candidate) => {
      return (
        point.x >= candidate.x &&
        point.x <= candidate.x + candidate.width &&
        point.y >= candidate.y &&
        point.y <= candidate.y + candidate.height
      );
    });
    if (!region) {
      // Only claim empty space: the next note's body must always win.
      const tail = state.noteHitRegions.findLast(n => n.endsHere && n.width < 15 &&
        point.y >= n.y && point.y <= n.y+n.height && point.x > n.x+n.width && point.x <= n.x+n.width+4);
      return tail ? {...tail, edge:"end"} : null;
    }
    const edgeSize = Math.min(10, region.width * 0.33);
    return {
      ...region,
      edge: region.endsHere && point.x >= region.x + region.width - edgeSize ? "end" : "body",
    };
  }

  function hitTestVelocity(point) {
    const metrics = state.rollMetrics;
    if (
      !metrics ||
      !metrics.velocityHeight ||
      point.y < metrics.velocityTop ||
      point.y > metrics.velocityTop + metrics.velocityHeight ||
      point.x < metrics.left ||
      point.x > metrics.left + metrics.rollWidth
    ) {
      return null;
    }
    const selectedIds = selectedNoteIds();
    if (selectedIds.length) {
      return { note_id: selectedIds[0] };
    }
    const exact = [...state.velocityHitRegions].reverse().find((region) => {
      return point.x >= region.x && point.x <= region.x + region.width;
    });
    if (exact) return exact;

    return state.velocityHitRegions
      .map((region) => ({
        ...region,
        distance: Math.abs(point.x - (region.x + region.width / 2)),
      }))
      .sort((a, b) => a.distance - b.distance)[0] || null;
  }

  function selectedOrHitNoteIds(hit, selectedAtStart = selectedNoteIds()) {
    return selectedAtStart.includes(hit.note_id) ? selectedAtStart : [hit.note_id];
  }


  function pointToBeatPitch(point) {
    const metrics = state.rollMetrics;
    const x = clamp(point.x, metrics.left, metrics.left + metrics.rollWidth);
    const y = clamp(point.y, metrics.top, metrics.top + metrics.rollHeight);
    const startBeats = metrics.visibleStartBeat + ((x - metrics.left) / metrics.rollWidth) * metrics.visibleDuration;
    const pitchOffset = Math.floor(((y - metrics.top) / metrics.rollHeight) * metrics.pitchSpan);
    return {
      start_beats: clamp(startBeats, 0, metrics.fullEndBeat),
      pitch: clamp(metrics.maxPitch - pitchOffset, metrics.minPitch, metrics.maxPitch),
    };
  }

  function velocityFromPoint(point, metrics = state.rollMetrics) {
    if (!metrics) return 96;
    const y = clamp(point.y, metrics.velocityTop, metrics.velocityTop + metrics.velocityHeight);
    return Math.round(clamp(127 - ((y - metrics.velocityTop) / metrics.velocityHeight) * 126, 1, 127));
  }


  function normalizedRect(start, current) {
    const x = Math.min(start.x, current.x);
    const y = Math.min(start.y, current.y);
    return {
      x,
      y,
      width: Math.abs(current.x - start.x),
      height: Math.abs(current.y - start.y),
    };
  }

  function rectsIntersect(a, b) {
    return a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y;
  }

  function toggleNoteIds(baseIds, toggledIds) {
    const current = new Set(baseIds);
    toggledIds.forEach((noteId) => {
      if (current.has(noteId)) current.delete(noteId);
      else current.add(noteId);
    });
    return [...current];
  }

  function updatePianoRollCursor(event) {
    const point = canvasPoint(event);
    if (!state.rollMetrics) return;
    if(viewportRail(state.rollMetrics).contains(point)){
      el.canvas.dataset.tool="pan";
      return;
    }
    if (isRulerPoint(point)) {
      el.canvas.dataset.tool = "seek";
      return;
    }
    const velocityHit = hitTestVelocity(point);
    const hit = hitTestNote(point);
    el.canvas.dataset.tool = !canEdit() || modifiesSelection(event) ? (hit || velocityHit ? "pick" : "select") :
      velocityHit ? "velocity" : hit?.edge === "end" ? "resize" : hit ? "move" : "select";
  }

  function drawInteractionOverlay() {
    const interaction = state.interaction;
    if (!interaction?.hasMoved || !state.rollMetrics) return;

    if (interaction.type === "box-select") {
      const box = normalizedRect(interaction.start, interaction.current);
      ctx.fillStyle = "rgba(75, 168, 255, 0.12)";
      ctx.strokeStyle = "rgba(75, 168, 255, 0.78)";
      ctx.lineWidth = 1.5;
      roundRect(ctx, box.x, box.y, box.width, box.height, 8);
      ctx.fill();
      ctx.stroke();
      drawFloatingLabel(
        interaction.current.x + 12,
        interaction.current.y - 28,
        interaction.toggle ? "切换选择" : "框选",
        selectionInk,
      );
      return;
    }

    if (interaction.type === "velocity-edit") {
      const metrics = state.rollMetrics;
      if (!metrics.velocityHeight) return;
      const velocity = velocityFromPoint(interaction.current, interaction.metrics);
      const y = metrics.velocityTop + metrics.velocityHeight - (velocity / 127) * metrics.velocityHeight;
      ctx.beginPath();
      ctx.moveTo(metrics.left, y);
      ctx.lineTo(metrics.left + metrics.rollWidth, y);
      ctx.strokeStyle = selectionInk;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      drawFloatingLabel(interaction.current.x + 12, interaction.current.y - 28, `力度 ${velocity}`, selectionInk, 80);
      return;
    }

    if (!["note-drag", "note-resize"].includes(interaction.type) || !interaction.hit) return;
    const delta = noteGestureDelta(interaction, interaction.current, !noteWriting.value.snap || interaction.altKey);
    const metrics = state.rollMetrics;
    const dx = interaction.type === "note-resize" ? 0 : (delta.delta_beats / metrics.visibleDuration) * metrics.rollWidth;
    const dw = interaction.type === "note-resize" ? (delta.delta_beats / metrics.visibleDuration) * metrics.rollWidth : 0;
    const dy = interaction.type === "note-resize" ? 0 : (-delta.delta_pitch / metrics.pitchSpan) * metrics.rollHeight;
    const dragged = new Set(interaction.noteIds);

    ctx.save();
    ctx.globalAlpha = 0.48;
    ctx.fillStyle = "#b9d9ec";
    ctx.strokeStyle = selectionInk;
    ctx.lineWidth = 2;
    state.noteHitRegions
      .filter((region) => dragged.has(region.note_id))
      .forEach((region) => {
        roundRect(ctx, region.x + dx, region.y + dy, Math.max(4, region.width + dw), region.height, 5);
        ctx.fill();
        ctx.stroke();
      });
    ctx.restore();

    const edgeBeat = interaction.hit.start_beats + delta.delta_beats + (interaction.type === "note-resize" ? interaction.hit.duration_beats : 0);
    if (noteWriting.value.snap && !interaction.altKey && Math.abs(edgeBeat / interaction.grid - Math.round(edgeBeat / interaction.grid)) < 1e-8) {
      const x = metrics.left + (edgeBeat - metrics.visibleStartBeat) / metrics.visibleDuration * metrics.rollWidth;
      ctx.fillStyle = selectionInk;
      ctx.fillRect(x, metrics.top, 1, metrics.rollHeight);
    }
    const beatLabel = Number(delta.delta_beats.toFixed(3));
    const label =
      interaction.type === "note-resize"
        ? `${Number((interaction.hit.duration_beats + delta.delta_beats).toFixed(3))} ${locale()==="en" ? "beats" : "拍"}`
        : `${beatLabel >= 0 ? "+" : ""}${beatLabel} 拍 / ${delta.delta_pitch >= 0 ? "+" : ""}${delta.delta_pitch} 半音`;
    drawFloatingLabel(interaction.current.x + 12, interaction.current.y - 28, label, selectionInk, 170);
  }

  function drawFloatingLabel(x, y, label, color, width = 92) {
    const {left,rollWidth} = state.rollMetrics;
    x = clamp(x, left, Math.max(left, left + rollWidth - width));
    y = clamp(y, 2, Math.max(2, el.canvas.height / (window.devicePixelRatio || 1) - 25));
    ctx.fillStyle = "#fffefa";
    ctx.strokeStyle = "#baccc1";
    ctx.lineWidth = 1;
    roundRect(ctx, x, y, width, 24, 5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.font = "11px Cascadia Code, monospace";
    ctx.fillText(label, x + 10, y + 16);
  }

  function drawVelocityLane(allNotes, selected, now) {
    const metrics = state.rollMetrics;
    const { left, rollWidth, velocityTop, velocityHeight } = metrics;
    ctx.fillStyle = "#f7f9fa";
    ctx.fillRect(left, velocityTop, rollWidth, velocityHeight);
    ctx.strokeStyle = "#c1d1c5";
    ctx.strokeRect(left, velocityTop, rollWidth, velocityHeight);
    ctx.fillStyle = "#3d5b50";
    ctx.font = "600 11px Aptos, Microsoft YaHei UI, sans-serif";
    ctx.fillText(locale()==="en" ? "Velocity" : "力度", 12, velocityTop + 15);

    [32, 64, 96, 127].forEach((velocity) => {
      const y = velocityTop + velocityHeight - (velocity / 127) * velocityHeight;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(left + rollWidth, y);
      ctx.strokeStyle = velocity === 64 ? "#bbcdc0" : "#dbe5dc";
      ctx.stroke();
    });

    state.velocityHitRegions = [];
    const sorted = selected.size ? [...allNotes.filter(note => !selected.has(note.note_id)),
      ...allNotes.filter(note => selected.has(note.note_id))] : allNotes;
    const ink = trackColor(allNotes[0]?.trackIndex ?? 0);
    sorted.forEach((note) => {
      const span = noteDisplaySpan(note, metrics);
      if (!span) return;
      const { x, width, paintX, paintWidth } = span;
      const barHeight = Math.max(3, (Number(note.velocity || 96) / 127) * velocityHeight);
      const y = velocityTop + velocityHeight - barHeight;
      const active = selected.has(note.note_id);
      ctx.fillStyle = ink;
      ctx.globalAlpha = active ? 1 : 0.68;
      roundRect(ctx, paintX, y, paintWidth, barHeight, 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      if (active) drawSelectionOutline(paintX, y, paintWidth, barHeight, 2, pulses.get(note.note_id), now);
      state.velocityHitRegions.push({
        note_id: note.note_id,
        track_id: note.track_id,
        clip_id: note.clip_id,
        x,
        y: velocityTop,
        width,
        height: velocityHeight,
      });
    });
  }

  function viewportRail({left,rollWidth,top,rollHeight,fullEndBeat,visibleStartBeat,visibleDuration}){
    const range=Math.max(0,fullEndBeat-visibleDuration);
    const width=Math.min(rollWidth,Math.max(28,rollWidth*visibleDuration/fullEndBeat));
    const travel=Math.max(0,rollWidth-width);
    const x=left+(range?travel*visibleStartBeat/range:0);
    const y=top+rollHeight;
    return {x,width,travel,range,contains:p=>travel>0 && p.x>=left && p.x<=left+rollWidth && p.y>=y && p.y<y+13};
  }

  function drawViewportRuler() {
    const {left,rollWidth,top,rollHeight}=state.rollMetrics;
    const y=top+rollHeight+3;
    const rail=viewportRail(state.rollMetrics);
    ctx.fillStyle = "#e4e9eb";
    roundRect(ctx,left,y,rollWidth,7,3);
    ctx.fill();
    ctx.fillStyle=state.interaction?.type==="pan"?"#24694f":"#829e92";
    roundRect(ctx,rail.x,y,rail.width,7,3);
    ctx.fill();
  }

  function drawBackground(width, height) {
    ctx.fillStyle = "#fafbfb";
    ctx.fillRect(0, 0, width, height);
  }

  function drawGrid(left, top, width, height, visibleStartBeat, visibleEndBeat, minPitch, maxPitch, gridBeats, scale, keys) {
    const visibleDuration = visibleEndBeat - visibleStartBeat;
    const pitchSpan = maxPitch - minPitch + 1;
    const rowHeight = height / pitchSpan;
    const clock = projectTimeline(state.project);

    ctx.fillStyle = "#dfe5e6";
    ctx.fillRect(0, top, left, height);
    for (let pitch = maxPitch; pitch >= minPitch; pitch -= 1) {
      const row = maxPitch - pitch;
      const y = top + row * rowHeight;
      const black = isBlackPitch(pitch);
      const unavailable = keys?.[pitch] === "0";
      ctx.fillStyle = unavailable ? "#dcdfe1" : black ? "#f1f4f6" : "#fff";
      ctx.fillRect(left, y, width, rowHeight);
      if (!unavailable && scale?.has(pitch % 12)) {
        ctx.fillStyle = "rgba(133,187,160,0.13)";
        ctx.fillRect(left,y,width,rowHeight);
      }
      ctx.fillStyle = pitch===activeKey ? "#c4e9dc" : unavailable ? "#dcdfe1" : "#fff";
      ctx.fillRect(0, y + 0.5, left - 1, Math.max(1, rowHeight - 1));
      if (black) {
        const blackKeyHeight = rowHeight * 0.68;
        const blackKeyY = y + (rowHeight - blackKeyHeight) / 2;
        ctx.fillStyle = pitch===activeKey ? "#20664e" : unavailable ? "#a7afb3" : "#606e76";
        roundRect(ctx, 0, blackKeyY, left - 31, blackKeyHeight, 2);
        ctx.fill();
      }
      ctx.fillStyle = "#274136";
      ctx.font = `${pitch % 12 === 0 ? "600 " : ""}${Math.max(8, Math.min(10, rowHeight - 1))}px Cascadia Code, monospace`;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      if (rowHeight >= 8 || pitch % 12 === 0) {
        ctx.fillText(noteName(pitch), left - 9, y + rowHeight / 2);
      }
      ctx.beginPath();
      ctx.moveTo(0, y + rowHeight);
      ctx.lineTo(left + width, y + rowHeight);
      ctx.strokeStyle = pitch % 12 === 0 ? "#c5cfd3" : "#edf0f1";
      ctx.lineWidth = pitch % 12 === 0 ? 1.2 : 1;
      ctx.stroke();
    }
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";

    const ticks = clock.ticks(clock.meterAt(visibleStartBeat).start,visibleEndBeat);
    const bars = ticks.filter(mark=>mark.beat===1);
    for (const [index,mark] of bars.entries()) {
      if (mark.bar % 2 === 1) continue;
      const start = Math.max(visibleStartBeat, mark.at);
      const end = Math.min(visibleEndBeat,bars[index+1]?.at ?? visibleEndBeat);
      if (end <= start) continue;
      const x = left + ((start - visibleStartBeat) / visibleDuration) * width;
      const barWidth = ((end - start) / visibleDuration) * width;
      ctx.fillStyle = "rgba(133, 171, 150, 0.07)";
      ctx.fillRect(x, top, barWidth, height);
    }

    let step = Math.max(0.0625, Number(gridBeats) || 0.25);
    while ((step / visibleDuration) * width < 7) step *= 2;
    const firstStep = Math.floor(visibleStartBeat / step) * step;
    for (let beat = firstStep; beat <= visibleEndBeat + step * 0.25; beat += step) {
      if (beat < visibleStartBeat - 0.0001) continue;
      const x = left + ((beat - visibleStartBeat) / visibleDuration) * width;
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, top + height);
      ctx.strokeStyle = "#e9edef";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    for (const tick of ticks) {
      if (tick.at < visibleStartBeat) continue;
      const isBar = tick.beat === 1;
      if (!isBar && tick.unit / visibleDuration * width < 4) continue;
      const x = left + ((tick.at - visibleStartBeat) / visibleDuration) * width;
      ctx.beginPath(); ctx.moveTo(x,top); ctx.lineTo(x,top+height);
      ctx.strokeStyle = isBar ? "#92a5ae" : "#cbd5d9";
      ctx.lineWidth = isBar ? 1.5 : 1;
      ctx.stroke();
      if ((isBar ? tick.unit*tick.numerator : tick.unit) / visibleDuration * width >= 25) {
        ctx.fillStyle = isBar ? "#244c3d" : "#556d60";
        ctx.font = isBar ? "600 10px Cascadia Code, monospace" : "9px Cascadia Code, monospace";
        ctx.fillText(isBar ? String(tick.bar) : `.${tick.beat}`, x + 5, top - 8);
      }
    }
  }

  function isBlackPitch(pitch) {
    return [1, 3, 6, 8, 10].includes(((pitch % 12) + 12) % 12);
  }

  function maximumZoom(projectLength) {
    return Math.max(12, projectLength / 4);
  }

  function clampViewToProject() {
    const projectLength = Math.max(8, projectEndBeat());
    state.view.zoomX = clamp(Number(state.view.zoomX) || 1, 1, maximumZoom(projectLength));
    const visibleDuration = Math.max(1, projectLength / state.view.zoomX);
    state.view.scrollBeat = clamp(Number(state.view.scrollBeat) || 0, 0, Math.max(0, projectLength - visibleDuration));
  }

  function clampPitchView(count = renderedPitchCount) {
    state.view.pitchTop = clamp(
      Math.round(Number(state.view.pitchTop) || 84),
      count - 1,
      127,
    );
  }

  function visiblePitchRange(count = renderedPitchCount) {
    clampPitchView(count);
    const maxPitch = state.view.pitchTop;
    return {
      minPitch: maxPitch - count + 1,
      maxPitch,
      pitchSpan: count,
    };
  }

  function fitPitchView(notes, keys, pitchSpan) {
    if (!notes.length) {
      let center = 60;
      if (keys?.includes("1")) {
        for (let distance = 0; distance < 128; ++distance) {
          if (keys[60 + distance] === "1") { center = 60 + distance; break; }
          if (keys[60 - distance] === "1") { center = 60 - distance; break; }
        }
      }
      state.view.pitchTop = center + Math.floor(pitchSpan / 2);
      return;
    }
    const lowest = Math.min(...notes.map((note) => note.pitch));
    const highest = Math.max(...notes.map((note) => note.pitch));
    const center = (lowest + highest) / 2;
    const idealTop = clamp(Math.round(center + (pitchSpan - 1) / 2), pitchSpan - 1, 127);
    state.view.pitchTop = idealTop;
    if (highest - lowest >= pitchSpan) {
      // A wide phrase may straddle an entirely empty middle register.
      // Fit as many written notes as the current viewport allows.
      const counts = new Uint32Array(128);
      for (const note of notes) counts[note.pitch]++;
      let visible = 0, best = -1;
      for (let top = 0; top < 128; ++top) {
        visible += counts[top] - (counts[top - pitchSpan] || 0);
        if (top < pitchSpan - 1) continue;
        if (visible > best ||
            (visible === best && Math.abs(top - idealTop) < Math.abs(state.view.pitchTop - idealTop))) {
          best = visible;
          state.view.pitchTop = top;
        }
      }
    }
  }


  return {
    grid,
    syncTimeline: () => { if (linked && state.editorOpen) renderPianoRoll(); },
    followPlayback(beat, previous) {
      const m = state.rollMetrics;
      if (!state.editorOpen || linked || !m || m.visibleEndBeat >= m.fullEndBeat && beat >= m.visibleStartBeat && beat <= m.visibleEndBeat) return;
      const next = followStart(beat, previous, m.visibleStartBeat, m.visibleDuration);
      if (next !== undefined) {
        panTo(next);
        renderPianoRoll();
      }
    },
    unlinkTimeline: () => setLinked(false),
    render: renderPianoRoll,
    updatePlayhead,
    runViewAction,
    handleWheel: handlePianoRollWheel,
    handlePointerDown: handlePianoRollPointerDown,
    handlePointerMove: handlePianoRollPointerMove,
    handlePointerUp: handlePianoRollPointerUp,
    handleClickFallback: handlePianoRollClickFallback,
    addNote: addNoteFromCanvas,
    cancelInteraction: cancelPianoRollInteraction,
    releaseInteraction: event => {
      if (state.interaction?.pointerId === event.pointerId) cancelPianoRollInteraction();
    },
    updateModifier: event => {
      if (!state.interaction || state.interaction.altKey === event.altKey) return;
      state.interaction.altKey = event.altKey;
      renderPianoRoll();
    },
    selectAllNotes,
    focusClipView: clickedBeat => { pendingFocus = { clickedBeat }; },
    clampViewToProject,
  };
}
