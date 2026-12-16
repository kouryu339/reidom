import { t } from "../../shared/i18n.js";
import { createContextMenu } from "../../shared/context-menu.js";
import { createTrackHeader, updateTrackHeader } from "./track-header.js";
import { confirmAction } from "../../shared/dialogs.js";
import { followStart } from "../../shared/playback-follow.js";
import { regionPreviewBars } from "./region-preview.js";
import { createClipMovePlan, resolveClipDrop, clipEdgeBounds } from "./clip-move.js";
import { createClipMovePreview } from "./clip-move-preview.js";
import { updateTrackFades } from "./track-fades.js";
import { projectTimeline } from "../../shared/musical-time.js";
import { spanFields } from "../workspace/project-readout.js";
import { bindPlayheadDrag } from "../../shared/playhead-drag.js";

export function createArrangementController({
  state,
  elements,
  clipClipboard,
  executeCommand,
  canEdit,
  getProjectEndBeat,
  getSelectedClipIds,
  getSelectedTrackIds,
  getTransportBeat,
  getBeatsPerBar,
  openEditor,
  toggleTrackControl,
  openTrackEffects,
  openClipProperties,
  countEnabledEffects,
  addTrack,
  referenceMusic,
  reportError,
  onTimelineChange = () => {},
  onReferenceChange = () => {},
  playheadDrag,
  helpers,
}) {
  const el = elements;
  const executeProjectCommand = executeCommand;
  const projectEndBeat = getProjectEndBeat;
  const selectedClipIds = getSelectedClipIds;
  const selectedTrackIds = getSelectedTrackIds;
  const transportPositionBeats = getTransportBeat;
  const currentBeatsPerBar = getBeatsPerBar;
  const { clamp, escapeHtml, snapBeat, trackColor } = helpers;
  const manual = () => state.project?.editing?.mode === "manual";
  const trackRows = el.arrangementGrid.querySelector("#arrangement-tracks");
  const menu = createContextMenu(reportError, manual);
  let timelineBeats = 0;
  let timelineProjectId = null;
  let autoScrollFrame = null;
  let dragPointer = null;
  let rulerKey = "";
  let referenceOwner = null;
  const referenceTracks = new Set(), referenceClips = new Set();
  function paintReferences() {
    for (const row of el.arrangementGrid.querySelectorAll(".arrangement-row"))
      row.classList.toggle("music-reference-selected", referenceTracks.has(row.dataset.trackId));
    for (const clip of el.arrangementGrid.querySelectorAll(".clip"))
      clip.classList.toggle("music-reference-selected", referenceClips.has(clip.dataset.clipId));
  }
  function clearReferenceSelection() {
    if (!referenceTracks.size && !referenceClips.size) return;
    referenceTracks.clear(); referenceClips.clear(); paintReferences();
    onReferenceChange();
  }
  function toggleReference(kind, id, additive) {
    const picked = kind === "track" ? referenceTracks : referenceClips;
    const other = kind === "track" ? referenceClips : referenceTracks;
    if (kind === "track" && additive && !picked.size && !other.size)
      for (const selected of selectedTrackIds()) picked.add(selected);
    other.clear();
    if (!additive) { picked.clear(); picked.add(id); }
    else if (picked.has(id)) picked.delete(id);
    else picked.add(id);
    paintReferences();
    onReferenceChange();
  }
  function musicActions({ track, clip }, trigger) {
    if (!referenceMusic) return [];
    const knownTracks = new Set(state.project.tracks.map(item => item.track_id));
    const knownClips = new Set(state.project.clips.map(item => item.clip_id));
    let target;
    if (clip) {
      const selected = referenceClips.size ? [...referenceClips] : selectedClipIds();
      target = { trackIds: [], clipIds: (selected.includes(clip.clip_id) ? selected : [clip.clip_id]).filter(id => knownClips.has(id)) };
    } else {
      const selected = referenceTracks.size ? [...referenceTracks] : selectedTrackIds();
      target = { trackIds: (selected.includes(track.track_id) ? selected : [track.track_id]).filter(id => knownTracks.has(id)), clipIds: [] };
      if (selectedTrackIds().includes(track.track_id) && state.selection?.range?.end_beats > state.selection?.range?.start_beats)
        target.range = { ...state.selection.range };
    }
    const projectId = state.project.project_id;
    const run = choose => {
      if (projectId !== state.project.project_id) throw new Error("作品已切换，请重新选择引用");
      return referenceMusic(target, { choose, trigger });
    };
    return [
      { label:t("ctxPrompt"), readonly:true, run:() => run(false) },
      { label:t("ctxRef"), readonly:true, run:() => run(true) },
    ];
  }
  document.addEventListener("pointerdown", event => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.target.closest?.(".arrangement-context-menu, #project-readout, dialog")) return;
    if (!manual() && event.target.closest?.(".clip")) return;
    clearReferenceSelection();
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog[open]")) clearReferenceSelection();
  });
  const trackHeadWidth = () => Number.parseFloat(getComputedStyle(el.arrangementGrid).getPropertyValue("--track-head")) || 208;
  function cancelDrag() {
    stopAutoScroll();
    state.rangeInteraction?.overlay.remove();
    state.rangeInteraction = null;
    resetClipPreview();
  }
  function resetClipPreview() {
    const drag = state.clipInteraction;
    if (!drag) return;
    state.clipInteraction = null;
    drag.preview?.clear();
    drag.element.style.left = drag.initialLeft;
    drag.element.style.width = drag.initialWidth;
    if (drag.element.hasPointerCapture?.(drag.pointerId))
      drag.element.releasePointerCapture(drag.pointerId);
  }
  window.addEventListener("pointercancel", cancelDrag);
  window.addEventListener("blur", cancelDrag);
  window.addEventListener("pointermove", handleClipPointerMove);
  window.addEventListener("pointerup", handleClipPointerUp);
  window.addEventListener("pointermove", handleRangePointerMove);
  window.addEventListener("pointerup", handleRangePointerUp);
  el.arrangementGrid.addEventListener("scroll", syncArrangementScroll);
  el.arrangementGrid.addEventListener("wheel", handleArrangementWheel, { passive: false });
  if (el.barScale && playheadDrag) bindPlayheadDrag(el.barScale,{
    ...playheadDrag,
    begin() {
      if (state.project.project_id === "empty" || state.clipInteraction || state.rangeInteraction) return;
      const content = el.barScale.getBoundingClientRect();
      const viewport = el.timelineViewport.getBoundingClientRect();
      const pixels = state.arrangementPixelsPerBeat;
      return { x:content.left,pixels,min:Math.max(0,(viewport.left-content.left)/pixels),
        max:Math.min(timelineBeats,(viewport.right-content.left)/pixels),
        snap:snapBeat,
        projectId:state.project.project_id };
    },
  });
  el.arrangementGrid.parentElement.addEventListener("contextmenu", event => {
    if (event.target.closest(".arrangement-row, .arrangement-rulers")) return;
    event.preventDefault();
    if (!manual()) { menu.close(); return; }
    menu.open(event, [{ label: t("ctxTrack"), run: addTrack }]);
  });

  function updateTimeline(requestedScroll = el.arrangementGrid.scrollLeft) {
    const bar = currentBeatsPerBar(0);
    if (timelineProjectId !== state.project.project_id) {
      timelineProjectId = state.project.project_id;
      timelineBeats = 0;
    }
    const ppb = state.arrangementPixelsPerBeat;
    const rulers = el.arrangementGrid.previousElementSibling;
    const gutter = el.arrangementGrid.offsetWidth - el.arrangementGrid.clientWidth;
    rulers?.style.setProperty("--timeline-gutter", `${gutter}px`);
    const visibleWidth = Math.max(0, el.arrangementGrid.clientWidth - trackHeadWidth());
    const visibleEnd = (requestedScroll + visibleWidth) / ppb;
    const chordEnd = (state.project.chords || []).reduce((end,chord)=>Math.max(end,chord.start_beats + chord.duration_beats),0);
    const needed = Math.max(projectEndBeat() + bar * 4, chordEnd, visibleEnd + bar * 4, bar * 16);
    const chunk = bar * 16;
    timelineBeats = Math.max(timelineBeats, Math.ceil(needed / chunk) * chunk);
    const width = Math.max(visibleWidth, timelineBeats * ppb);
    el.arrangementGrid.style.setProperty("--timeline-width", width + "px");
    el.arrangementGrid.style.setProperty("--beat-width", ppb * (4 / (state.project.time_signatures?.[0]?.denominator || 4)) + "px");
    el.arrangementGrid.style.setProperty("--bar-width", ppb * bar + "px");
    renderTimelineRuler(timelineBeats, bar, ppb, width, requestedScroll);
    onTimelineChange(width,requestedScroll,ppb);
  }

  function stopAutoScroll() {
    if (autoScrollFrame !== null) cancelAnimationFrame(autoScrollFrame);
    autoScrollFrame = null; dragPointer = null;
  }
  function startAutoScroll(event) {
    dragPointer = { clientX: event.clientX, clientY: event.clientY };
    if (autoScrollFrame !== null) return;
    let previous = performance.now();
    function frame(now) {
      if (!state.clipInteraction || !dragPointer) { stopAutoScroll(); return; }
      if (!dragIsCurrent(state.clipInteraction)) { cancelDrag(); return; }
      const rect = el.arrangementGrid.getBoundingClientRect();
      const edge = 48;
      const scroll = (cursor, start, end) => {
        if (cursor < start || cursor >= end) return 0;
        const towardStart = Math.max(0, 1 - (cursor - start) / edge);
        const towardEnd = Math.max(0, 1 - (end - cursor) / edge);
        return (towardEnd - towardStart) * 600 * Math.min(0.05, (now - previous) / 1000);
      };
      const delta = scroll(dragPointer.clientX, rect.left + trackHeadWidth(), rect.right);
      const vertical = state.clipInteraction.type === "move" ? scroll(dragPointer.clientY, rect.top, rect.bottom) : 0;
      previous = now;
      if (delta) {
        const left = Math.max(0, el.arrangementGrid.scrollLeft + delta);
        updateTimeline(left);
        el.arrangementGrid.scrollLeft = left;
        syncArrangementScroll();
      }
      if (vertical) el.arrangementGrid.scrollTop += vertical;
      if (delta || vertical) previewClip(dragPointer);
      autoScrollFrame = requestAnimationFrame(frame);
    }
    autoScrollFrame = requestAnimationFrame(frame);
  }
  async function openClip(clip, clickedBeat) {
    const id = state.project.project_id, epoch = state.project.editing?.edit_epoch;
    const applied = await executeProjectCommand("selection.set", { track_ids: [clip.track_id], note_ids: [], clip_ids: [clip.clip_id] }, { quiet: true });
    if (!applied || state.project.project_id !== id || state.project.editing?.edit_epoch !== epoch ||
        !state.project.clips.some(item => item.clip_id === clip.clip_id && item.track_id === clip.track_id)) return;
    openEditor(clip, true, clickedBeat);
  }

  function renderArrangement() {
    cancelDrag();
    if (referenceOwner !== state.project.project_id) {
      referenceOwner = state.project.project_id;
      clearReferenceSelection();
    }
    const scrollTop = timelineProjectId === state.project.project_id ? el.arrangementGrid.scrollTop : 0;
    if (!manual()) { menu.close(); stopAutoScroll(); }
    const selectedClips = new Set(selectedClipIds());
    const pixelsPerBeat = state.arrangementPixelsPerBeat;
    updateTimeline(state.arrangementScrollLeft);
    const routes = state.project.tracks;
    const clipsByTrack = new Map(routes.map(track => [track.track_id, []]));
    for (const clip of state.project.clips) clipsByTrack.get(clip.track_id)?.push(clip);
    const focused = document.activeElement;
    const focusedRow = focused?.closest(".arrangement-row");
    const focusTrackId = focusedRow?.dataset.trackId;
    const focusClipId = focused?.dataset.clipId;
    const focusRole = focused?.dataset.control ? `[data-control="${focused.dataset.control}"]` :
      focused?.hasAttribute("data-track-effects") ? "[data-track-effects]" : ".track-identity";
    trackRows.replaceChildren(
      ...routes.map((track, index) => {
        const row = document.createElement("article");
        const trackSelected = selectedTrackIds().includes(track.track_id);
        row.className = `arrangement-row${track.track_id === state.activeTrackId ? " active" : ""}${trackSelected ? " selected" : ""}`;
        row.dataset.trackId = track.track_id;
        row.style.setProperty("--track-color", trackColor(index));
        const clips = clipsByTrack.get(track.track_id);
        const enabledEffects = countEnabledEffects(track);
        const trackHeader = createTrackHeader({
          track, index, selected:trackSelected, active:track.track_id === state.activeTrackId,
          manual:manual(), effects:enabledEffects,
          select:event => {
            if (referenceMusic && (event.ctrlKey || event.metaKey)) {
              toggleReference("track", track.track_id, true);
            } else void selectArrangementTrack(track.track_id);
          },
          openSound:() => openTrackEffects(track.track_id),
          openMenu:(event, anchor) => menu.open(event,[...musicActions({ track }, anchor), ...(manual() ? trackActions(track) : [])],anchor),
          toggle:control => toggleTrackControl(track.track_id,control),
        });
        const lane = document.createElement("div");
        lane.className = "clip-lane";
        const grid = document.createElement("div");
        grid.className = "lane-beat-grid";
        grid.setAttribute("aria-hidden","true");
        lane.append(grid);
        row.append(trackHeader,lane);
        lane.dataset.trackId = track.track_id;
        for (const fade of track.gain_fades || []) {
          const overlay = document.createElement("span");
          overlay.className = fade.direction === "out" ? "track-fade fade-out" : "track-fade";
          overlay.setAttribute("aria-hidden","true");
          overlay.style.left = `${fade.start_beats * pixelsPerBeat}px`;
          overlay.style.width = `${(fade.end_beats - fade.start_beats) * pixelsPerBeat}px`;
          lane.append(overlay);
        }
        row.addEventListener("contextmenu", event => {
          event.preventDefault();
          if (trackHeader.contains(event.target)) {
            menu.open(event,[...musicActions({ track }, trackHeader.querySelector(".track-identity")), ...(manual() ? trackActions(track) : [])]);
            return;
          }
          const clipElement = event.target.closest(".clip");
          const clip = clipElement && state.project.clips.find(item => item.clip_id === clipElement.dataset.clipId);
          if (clip) {
            const selection = selectedClipIds();
            const clipIds = selection.includes(clip.clip_id) ? selection : [clip.clip_id];
            menu.open(event, [
              ...musicActions({ track, clip }, clipElement),
              ...(manual() ? [
              { label: t("notes"), run: () => openClip(clip) },
              { label: t("ctxProps"), run: () => openClipProperties(clip.clip_id) },
              { label: t("ctxCut"), run: () => clipClipboard.run("cut", {clipIds}) },
              { label: t("ctxCopy"), run: () => clipClipboard.run("copy", {clipIds}) },
              { label: t("ctxSplit"), run: () => executeProjectCommand("clips.split", { clip_ids: clipIds, at_beats: transportPositionBeats() }, { quiet: true }) },
              ...fadeActions(track),
              { label: clipIds.length > 1 ? t("ctxDeleteMany").replace("{count}",clipIds.length) : t("ctxDelete"), danger: true, run: () => executeProjectCommand("clips.delete", { clip_ids: clipIds }, { quiet: true }) },
              ] : []),
            ]);
          } else {
            const beat = event.target.closest(".clip-lane") ? Math.max(0, snapBeat(beatAtLanePointer(event, lane))) : transportPositionBeats();
            menu.open(event, [
              ...musicActions({ track }, trackHeader.querySelector(".track-identity")),
              ...(manual() ? [
              { label: t("ctxCreate"), disabled: !manual(), run: () => executeProjectCommand("clips.create", { track_id: track.track_id, start_beats: beat, duration_beats: currentBeatsPerBar(beat), name: track.name + " " + t("selClip") }, { quiet: true }) },
              { label: t("ctxPaste"), disabled: !clipClipboard.hasContent(), run: () => clipClipboard.run("paste", { trackId: track.track_id, beat }) },
              ...(clipClipboard.hasContent() ? [{ label:t("ctxOverwrite"), run:() =>
                clipClipboard.run("paste",{trackId:track.track_id,beat,overwrite:true}) }] : []),
              { label: t("ctxInsert"), disabled: !clips.some(clip => clip.start_beats >= beat),
                run: () => executeProjectCommand("clips.insert_time", {
                  track_id:track.track_id, at_beats:beat, duration_beats:currentBeatsPerBar(beat),
                }, {quiet:true}) },
              ...fadeActions(track),
              { label: t("ctxTrack"), run: addTrack },
              { label: t("ctxSettings"), disabled: !manual(), run: () => openTrackEffects(track.track_id) },
              { label: t("ctxRemove"), danger: true, run: () => deleteTrack(track.track_id) },
              ] : []),
            ]);
          }
        });
        lane.addEventListener("pointerdown", (event) => handleRangePointerDown(event, lane, track.track_id));
        lane.addEventListener("dblclick", (event) => {
          if (!manual()) return;
          if (event.target.closest(".clip")) return;
          event.preventDefault();
          const start = Math.max(0, snapBeat(beatAtLanePointer(event, lane)));
          void executeProjectCommand(
            "clips.create",
            { track_id: track.track_id, start_beats: start, duration_beats: currentBeatsPerBar(start), name: t("ctxMidi") },
            { quiet: true },
          );
        });
        const playhead = document.createElement("i");
        playhead.className = "arrangement-playhead";
        playhead.style.left = `${transportPositionBeats() * pixelsPerBeat}px`;
        playhead.setAttribute("aria-hidden", "true");
        lane.append(playhead);
        clips.forEach((clip) => {
          const clipEl = document.createElement("span");
          clipEl.className = `clip${selectedClips.has(clip.clip_id) ? " selected" : ""}`;
          clipEl.dataset.clipId = clip.clip_id;
          clipEl.tabIndex = 0;
          clipEl.setAttribute("role", "button");
          clipEl.setAttribute("aria-label", `${clip.name || t("ctxMidi")} · ${t('ctxOpen')}`);
          const facts = spanFields(projectTimeline(state.project),clip.start_beats,clip.duration_beats);
          clipEl.title = [clip.name || t("ctxMidi"), ...facts.map(({label,value})=>`${label} ${value}`)].join(" · ");
          clipEl.style.left = `${Number(clip.start_beats || 0) * pixelsPerBeat}px`;
          clipEl.style.width = `${Math.max(12, Number(clip.duration_beats || 0.25) * pixelsPerBeat)}px`;
          clipEl.innerHTML = `
            <span>${escapeHtml(clip.name || t("selClip"))}</span>
            <em aria-hidden="true">${regionPreviewBars(clip, pixelsPerBeat)}</em>
            <i title="${t("ctxResize")}"></i>
          `;
          clipEl.addEventListener("pointerdown", event => {
            if (!manual() && referenceMusic && event.button === 0) {
              event.stopPropagation();
              toggleReference("clip", clip.clip_id, event.ctrlKey || event.metaKey);
              return;
            }
            handleClipPointerDown(event, clip);
          });
          clipEl.addEventListener("lostpointercapture", event => {
            if (state.clipInteraction?.pointerId === event.pointerId) cancelDrag();
          });
          clipEl.addEventListener("keydown", (event) => {
            if (referenceMusic && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) {
              menu.open(event, musicActions({ track, clip }, clipEl), clipEl); return;
            }
            if (event.key === "Enter") {
              event.preventDefault();
              void openClip(clip);
            }
          });
          clipEl.addEventListener("dblclick", (event) => {
            event.preventDefault();
            event.stopPropagation();
            void openClip(clip, beatAtLanePointer(event, lane));
          });
          lane.append(clipEl);
        });
        return row;
      }),
    );

    el.arrangementGrid.scrollLeft = state.arrangementScrollLeft;
    el.arrangementGrid.scrollTop = scrollTop;
    if (el.timelineViewport) el.timelineViewport.scrollLeft = state.arrangementScrollLeft;
    if (focusedRow && document.activeElement === document.body) {
      const next = focusClipId
        ? [...el.arrangementGrid.querySelectorAll(".clip[data-clip-id]")].find(clip=>clip.dataset.clipId === focusClipId)
        : [...el.arrangementGrid.querySelectorAll(".arrangement-row")].find(row=>row.dataset.trackId === focusTrackId)?.querySelector(focusRole);
      next?.focus({preventScroll:true});
    }
    renderSelectedRange();
    paintReferences();
    syncSoundTarget(state.effectsTrackId);
  }

  function syncSoundTarget(trackId) {
    for (const button of el.arrangementGrid.querySelectorAll("[data-track-effects]")) {
      const expanded = String(button.closest(".arrangement-row")?.dataset.trackId === trackId);
      if (button.getAttribute("aria-expanded") !== expanded) button.setAttribute("aria-expanded", expanded);
    }
  }

  function focusTarget({ trackId, clipId }) {
    const target = clipId
      ? [...el.arrangementGrid.querySelectorAll(".clip")].find(node => node.dataset.clipId === clipId)
      : [...el.arrangementGrid.querySelectorAll(".arrangement-row")].find(node => node.dataset.trackId === trackId)
        ?.querySelector("[data-track-effects]");
    target?.focus({ preventScroll: true });
  }

  async function deleteTrack(trackId) {
    const owner = state.project.project_id, epoch = state.project.editing?.edit_epoch;
    const targetExists = () => state.project.project_id === owner && state.project.editing?.edit_epoch === epoch &&
      canEdit() && state.project.tracks.some(track => track.track_id === trackId);
    if (!targetExists()) return;
    if (state.project.clips.some(clip => clip.track_id === trackId) &&
        !await confirmAction(t("ctxConfirm"),t("ctxDeleteTrack"),t("ctxDeleteTrack"))) return;
    if (!targetExists()) return;
    await executeProjectCommand("tracks.delete", () => {
      if (!targetExists()) throw new Error("轨道已变化，未删除");
      return { track_id: trackId };
    }, { quiet: true });
  }

  function trackActions(track) {
    return [
      {label:t("sound"), run:() => openTrackEffects(track.track_id)},
      {label:track.arm ? t("ctxDisarm") : t("ctxArm"), run:() => toggleTrackControl(track.track_id,"record")},
      {label:track.monitor ? t("ctxMonitorOff") : t("ctxMonitorOn"), run:() => toggleTrackControl(track.track_id,"monitor")},
      {label:t("ctxDeleteTrack"), danger:true, run:() => deleteTrack(track.track_id)},
    ];
  }

  function syncSelectionVisuals() {
    const selectedTracks = new Set(selectedTrackIds());
    const selectedClips = new Set(selectedClipIds());
    document.querySelectorAll(".arrangement-row").forEach((row) => {
      const trackId = row.dataset.trackId || row.querySelector(".clip-lane")?.dataset.trackId;
      row.classList.toggle("active", trackId === state.activeTrackId);
      row.classList.toggle("selected", selectedTracks.has(trackId));
      updateTrackHeader(row.querySelector("header"),{active:trackId===state.activeTrackId,selected:selectedTracks.has(trackId)});
    });
    document.querySelectorAll(".arrangement-row .clip").forEach((clip) => {
      clip.classList.toggle("selected", selectedClips.has(clip.dataset.clipId));
    });
    document.querySelectorAll(".track-item").forEach((item) => {
      const trackId = item.dataset.trackId;
      item.classList.toggle("active", trackId === state.activeTrackId);
      item.classList.toggle("selected", selectedTracks.has(trackId));
    });
    renderSelectedRange();
  }

  function renderSelectedRange() {
    el.arrangementGrid.querySelector(".lane-selected-range")?.remove();
    const range = state.selection?.range;
    const tracks = selectedTrackIds();
    if (tracks.length !== 1 || !range || !(range.end_beats > range.start_beats)) return;
    const lane = [...el.arrangementGrid.querySelectorAll(".clip-lane")].find(node => node.dataset.trackId === tracks[0]);
    if (!lane) return;
    const band = document.createElement("span");
    band.className = "lane-selected-range";
    band.setAttribute("aria-hidden","true");
    band.style.left = `${range.start_beats * state.arrangementPixelsPerBeat}px`;
    band.style.width = `${(range.end_beats - range.start_beats) * state.arrangementPixelsPerBeat}px`;
    lane.append(band);
  }

  function fadeActions(track) {
    const range = state.selection?.range;
    if (!selectedTrackIds().includes(track.track_id) || !range || !(range.end_beats > range.start_beats)) return [];
    const hasFade = track.gain_fades?.some(fade => fade.start_beats === range.start_beats && fade.end_beats === range.end_beats);
    const apply = direction => executeProjectCommand("routes.set_state", () => {
      const current = state.project.tracks.find(item => item.track_id === track.track_id);
      if (!current) throw new Error("该轨道已变化");
      return { track_id:current.track_id, state:{ gain_fades:updateTrackFades(current.gain_fades,range,direction) } };
    },{quiet:true});
    return [
      { label:t("ctxFadeIn"), run:() => apply("in") },
      { label:t("ctxFadeOut"), run:() => apply("out") },
      ...(hasFade ? [{ label:t("ctxFadeClear"), run:() => apply(null) }] : []),
    ];
  }

  async function selectArrangementTrack(trackId) {
    state.activeTrackId = trackId;
    await executeProjectCommand(
      "selection.set",
      { track_ids: [trackId], note_ids: [], clip_ids: [] },
      { quiet: true },
    );
  }

  function renderTimelineRuler(timelineBeats, beatsPerBar, pixelsPerBeat, timelineWidth, scrollLeft = state.arrangementScrollLeft) {
    if (!el.barScale) return;
    el.barScale.style.width = `${timelineWidth}px`;
    const beatUnit = 4 / (state.project.time_signatures?.[0]?.denominator || 4);
    el.barScale.style.setProperty("--beat-width", `${pixelsPerBeat * beatUnit}px`);
    el.barScale.style.setProperty("--bar-width", `${pixelsPerBeat * beatsPerBar}px`);
    const firstBeat = Math.max(0, Math.floor(scrollLeft / pixelsPerBeat) - 16);
    const lastBeat = Math.min(timelineBeats, Math.ceil((scrollLeft + el.arrangementGrid.clientWidth) / pixelsPerBeat) + 16);
    const signatures = state.project.time_signatures || [];
    const key=JSON.stringify([firstBeat,lastBeat,pixelsPerBeat,signatures]);
    if(key===rulerKey)return;
    rulerKey=key;
    const marks = projectTimeline(state.project).ticks(firstBeat,lastBeat);
    const panel = el.arrangementGrid.parentElement;
    if (signatures.length > 1 && panel) {
      const start = firstBeat*pixelsPerBeat, width = Math.max(1,(lastBeat-firstBeat)*pixelsPerBeat+1);
      const path = isBar => marks.filter(mark=>(mark.beat===1)===isBar)
        .map(mark=>`M${(mark.at*pixelsPerBeat-start+.5).toFixed(2)} 0v1`).join("");
      const colors = getComputedStyle(panel);
      const beatInk = colors.getPropertyValue("--arrangement-beat").trim();
      const barInk = colors.getPropertyValue("--arrangement-bar").trim();
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="1" viewBox="0 0 ${width} 1" preserveAspectRatio="none"><path d="${path(false)}" stroke="${beatInk}"/><path d="${path(true)}" stroke="${barInk}"/></svg>`;
      panel.style.setProperty("--variable-grid",`url("data:image/svg+xml,${encodeURIComponent(svg)}") ${start}px 0 / ${width}px 100% no-repeat`);
      panel.classList.add("variable-meter");
    } else {
      panel?.classList.remove("variable-meter");
      panel?.style.removeProperty("--variable-grid");
    }
    const playhead = document.createElement("i");
    playhead.className = "arrangement-playhead";
    playhead.style.left = `${transportPositionBeats() * pixelsPerBeat}px`;
    playhead.setAttribute("aria-hidden","true");
    el.barScale.replaceChildren(
      ...marks.map(mark => {
        const tick = document.createElement("span");
        const isBar = mark.beat === 1;
        tick.className = `ruler-tick ${isBar ? "bar-tick" : "beat-tick"}`;
        tick.style.left = `${mark.at * pixelsPerBeat}px`;
        if (isBar) {
          const stride = Math.max(1,Math.ceil(30/(mark.unit*mark.numerator*pixelsPerBeat)));
          if ((mark.bar-1)%stride===0 || mark.change) tick.textContent = String(mark.bar).padStart(3, "0");
          if (mark.change) {
            const meter = `${mark.numerator}/${4/mark.unit}`;
            tick.title = `第 ${mark.bar} 小节起：${meter}`;
            if (mark.unit*mark.numerator*pixelsPerBeat>=62) tick.dataset.meterChange=meter;
          }
        } else if (mark.unit*pixelsPerBeat>=26) {
          tick.textContent = `.${mark.beat}`;
        }
        return tick;
      }),
      playhead,
    );
  }

  function syncArrangementScroll() {
    state.arrangementScrollLeft = el.arrangementGrid.scrollLeft;
    updateTimeline(state.arrangementScrollLeft);
    if (el.timelineViewport) el.timelineViewport.scrollLeft = state.arrangementScrollLeft;
  }

  function zoomAt(factor, x) {
    const anchorBeat = (state.arrangementScrollLeft + x) / state.arrangementPixelsPerBeat;
    state.arrangementPixelsPerBeat = clamp(state.arrangementPixelsPerBeat * factor, 12, 96);
    state.arrangementScrollLeft = Math.max(0, anchorBeat * state.arrangementPixelsPerBeat - x);
    renderArrangement();
  }

  function handleArrangementWheel(event) {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      const gridRect = el.arrangementGrid.getBoundingClientRect();
      const headerWidth = trackHeadWidth();
      const anchorX = clamp(event.clientX - gridRect.left, headerWidth, gridRect.width);
      zoomAt(Math.exp(-event.deltaY * 0.002), anchorX-headerWidth);
      return;
    }
    if (event.shiftKey && Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
      event.preventDefault();
      updateTimeline(Math.max(0, el.arrangementGrid.scrollLeft + event.deltaY));
      el.arrangementGrid.scrollLeft += event.deltaY;
    }
  }

  function beatAtLanePointer(event, lane) {
    return (event.clientX - lane.getBoundingClientRect().left) / state.arrangementPixelsPerBeat;
  }
  async function setArrangementPlayhead(beat) {
    await executeProjectCommand("transport.set_state", { position_beats:Math.max(0,snapBeat(beat)) }, { quiet:true });
  }


  function dragIsCurrent(drag) {
    return canEdit() && state.project.project_id === drag.projectId &&
      state.project.editing?.edit_epoch === drag.epoch && state.project.revision === drag.revision;
  }

  function handleClipPointerDown(event, clip) {
    if (!canEdit() || event.button !== 0 || event.altKey || state.clipInteraction || state.rangeInteraction) return;
    event.preventDefault();
    event.stopPropagation();
    const element = event.currentTarget;
    const rect = element.getBoundingClientRect();
    const edge = Math.min(10, rect.width * 0.28);
    const type = event.clientX <= rect.left + edge ? "trim-start" : event.clientX >= rect.right - edge ? "resize" : "move";
    const selection = selectedClipIds();
    const ids = type === "move" && selection.includes(clip.clip_id) ? [...selection] : [clip.clip_id];
    state.clipInteraction = {
      clip, ids, element, type, pointerId: event.pointerId,
      startX: event.clientX, startY: event.clientY, startScroll: el.arrangementGrid.scrollLeft,
      pixelsPerBeat: state.arrangementPixelsPerBeat,
      initialLeft: element.style.left, initialWidth: element.style.width,
      additive: event.ctrlKey || event.metaKey, hasMoved: false,
      projectId: state.project.project_id, epoch: state.project.editing?.edit_epoch, revision: state.project.revision,
    };
    element.setPointerCapture?.(event.pointerId);
  }

  function handleClipPointerMove(event) {
    const drag = state.clipInteraction;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!dragIsCurrent(drag)) { cancelDrag(); return; }
    event.preventDefault();
    previewClip(event);
    if (drag.hasMoved) startAutoScroll(event);
  }

  function previewClip(event) {
    const drag = state.clipInteraction;
    if (!drag) return;
    const dx = event.clientX - drag.startX + el.arrangementGrid.scrollLeft - drag.startScroll;
    const dy = event.clientY - drag.startY;
    drag.hasMoved ||= (drag.type === "move" ? Math.hypot(dx, dy) : Math.abs(dx)) > 3;
    if (!drag.hasMoved) return;
    const delta = snapBeat(dx / drag.pixelsPerBeat);
    if (drag.type !== "move") {
      drag.edge = clipEdgeBounds(drag.clip, drag.type, delta);
      drag.element.style.left = `${drag.edge.start * drag.pixelsPerBeat}px`;
      drag.element.style.width = `${Math.max(12, drag.edge.duration * drag.pixelsPerBeat)}px`;
      return;
    }
    drag.plan ??= createClipMovePlan(state.project, drag.ids, drag.clip.clip_id);
    if (!drag.plan) return;
    drag.preview ??= createClipMovePreview(el.arrangementGrid, drag.plan, drag.pixelsPerBeat);
    const lane = document.elementFromPoint(event.clientX, event.clientY)?.closest(".clip-lane");
    drag.targetTrackId = lane && el.arrangementGrid.contains(lane) ? lane.dataset.trackId : null;
    drag.drop = resolveClipDrop(drag.plan, drag.targetTrackId, delta);
    drag.preview.render(drag.drop);
  }

  async function handleClipPointerUp(event) {
    const drag = state.clipInteraction;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!dragIsCurrent(drag)) { cancelDrag(); return; }
    previewClip(event);
    cancelDrag();
    if (!drag.hasMoved) {
      const selected = new Set(selectedClipIds());
      if (drag.additive) {
        if (selected.has(drag.clip.clip_id)) selected.delete(drag.clip.clip_id);
        else selected.add(drag.clip.clip_id);
      } else {
        selected.clear();
        selected.add(drag.clip.clip_id);
      }
      state.activeTrackId = drag.clip.track_id;
      await executeProjectCommand("selection.set", { note_ids: [], clip_ids: [...selected] }, { quiet: true });
      return;
    }
    if (drag.type === "move" && !drag.drop) {
      reportError(!drag.plan ? "选区已变化，请重新选择片段" :
        drag.targetTrackId ? "整组片段放不下，请换一条目标轨道" : "请将片段拖到编排区的目标轨道");
      return;
    }
    const delta = drag.drop?.delta ?? drag.edge?.delta ?? 0;
    if (!delta && !drag.drop?.shift) return;
    const type = drag.type === "trim-start" ? "clips.trim_start" : `clips.${drag.type}`;
    await executeProjectCommand(type, () => {
      if (!dragIsCurrent(drag)) throw new Error("工程已变化，请重新拖动片段");
      return {
        clip_ids: drag.ids, delta_beats: delta,
        ...(drag.drop?.shift ? { anchor_clip_id: drag.clip.clip_id, target_track_id: drag.drop.trackId } : {}),
      };
    }, { quiet: true });
  }

  function handleRangePointerDown(event, lane, trackId) {
    if (!canEdit() || state.clipInteraction || state.rangeInteraction) return;
    if (event.button !== 0 || (!event.altKey && event.target.closest(".clip"))) return;
    event.preventDefault();
    const startBeat = Math.max(0, snapBeat(beatAtLanePointer(event, lane)));
    const overlay = document.createElement("span");
    overlay.className = "arrangement-range-selection";
    overlay.style.left = `${startBeat * state.arrangementPixelsPerBeat}px`;
    overlay.style.width = "1px";
    lane.append(overlay);
    state.rangeInteraction = { lane, trackId, startBeat, currentBeat: startBeat, overlay, moved: false };
    lane.setPointerCapture?.(event.pointerId);
  }

  function handleRangePointerMove(event) {
    const interaction = state.rangeInteraction;
    if (!interaction) return;
    const beat = Math.max(0, snapBeat(beatAtLanePointer(event, interaction.lane)));
    interaction.currentBeat = beat;
    interaction.moved ||= beat !== interaction.startBeat;
    const start = Math.min(interaction.startBeat, beat);
    const end = Math.max(interaction.startBeat, beat);
    interaction.overlay.style.left = `${start * state.arrangementPixelsPerBeat}px`;
    interaction.overlay.style.width = `${Math.max(1, (end - start) * state.arrangementPixelsPerBeat)}px`;
  }

  async function handleRangePointerUp() {
    const interaction = state.rangeInteraction;
    if (!interaction) return;
    state.rangeInteraction = null;
    interaction.overlay.remove();
    const start = Math.min(interaction.startBeat, interaction.currentBeat);
    const end = Math.max(interaction.startBeat, interaction.currentBeat);
    state.activeTrackId = interaction.trackId;
    if (!interaction.moved) {
      await executeProjectCommand("selection.set", { track_ids:[interaction.trackId], note_ids:[], clip_ids:[] }, { quiet:true });
      await setArrangementPlayhead(start);
      return;
    }
    const clipIds = state.project.clips
      .filter((clip) => clip.track_id === interaction.trackId && clip.start_beats < end && clip.start_beats + clip.duration_beats > start)
      .map((clip) => clip.clip_id);
    await executeProjectCommand(
      "selection.set",
      { track_ids: [interaction.trackId], note_ids: [], clip_ids: clipIds, range: { start_beats: start, end_beats: end } },
      { quiet: true },
    );
  }


  return {
    viewport() {
      const grid = el.arrangementGrid;
      return { left:trackHeadWidth(), scroll:grid.scrollLeft, ppb:state.arrangementPixelsPerBeat, end:timelineBeats };
    },
    zoomAt,
    followPlayback(beat, previous) {
      const grid = el.arrangementGrid;
      const ppb = state.arrangementPixelsPerBeat;
      const next = followStart(beat, previous, grid.scrollLeft / ppb, (grid.clientWidth - trackHeadWidth()) / ppb);
      if (next !== undefined) this.panTo(next);
    },
    panTo(beat) {
      const next = Math.max(0, beat * state.arrangementPixelsPerBeat);
      updateTimeline(next);
      el.arrangementGrid.scrollLeft = next;
      syncArrangementScroll();
    },
    beatAtDrop(event) {
      const grid = el.arrangementGrid;
      const x = event.clientX - grid.getBoundingClientRect().left + grid.scrollLeft - trackHeadWidth();
      return Math.max(0, snapBeat(x / state.arrangementPixelsPerBeat));
    },
    revealBeat(beat) {
      const next = Math.max(0, beat * state.arrangementPixelsPerBeat - 20);
      updateTimeline(next);
      el.arrangementGrid.scrollLeft = next;
      syncArrangementScroll();
    },
    cancelDrag,
    reflow: () => { cancelDrag(); updateTimeline(state.arrangementScrollLeft); },
    render: renderArrangement,
    syncSelectionVisuals,
    syncSoundTarget,
    referenceSelection: () => ({ trackIds:[...referenceTracks],clipIds:[...referenceClips] }),
    focusTarget,
    selectTrack: selectArrangementTrack,
  };
}
