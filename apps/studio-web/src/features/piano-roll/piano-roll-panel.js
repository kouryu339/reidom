import { createPerformanceLane } from "./performance-lane.js";
import { createContextMenu } from "../../shared/context-menu.js";
import { bindDetailsOverlay } from "../../shared/anchored-overlay.js";
import { isDrumTrack } from "../audio/instrument-catalog.js";
import { bindNoteLength } from "../../shared/note-length-control.js";
import { selectionChordsByBar } from "./selection-chord.js";
import { onLocaleChange, t } from "../../shared/i18n.js";

export function createPianoRollPanel({ panel, controller, currentClip, trackFor, noteWriting, action, clipboard, canEdit, selectedNotes, getTimeline, canVaryChord, varyChord, canEditNote, editNote, clearSelection, close, report, getContext, execute }) {
  const canvas = panel.querySelector("canvas");
  const title = panel.querySelector("#active-track-label");
  const trackName = panel.querySelector("#editor-track-label");
  const selected = panel.querySelector("#roll-selection");
  const chord = panel.querySelector("#roll-chord");
  const operations = panel.querySelector("#note-operations");
  const snap = panel.querySelector("#roll-snap");
  const length = panel.querySelector("#roll-note-length");
  const quantize = panel.querySelector("#roll-quantize");
  const menu = createContextMenu(report, canEdit);
  const performanceLane = createPerformanceLane({panel, menu, getContext, execute, selectedNotes, report});
  const overlays = new Map();
  function closeMenu() {
    menu.close();
    for (const overlay of overlays.values()) overlay.close();
  }
  const quantizeSelected = () => { if (canEdit() && selectedNotes().length) return action("quantize"); };
  function openOperations(event, trigger) {
    event.preventDefault();
    if (!canEdit() || !currentClip()) return;
    const needsNotes = selectedNotes().length === 0;
    menu.open(event, [
      { label: "剪切 · Ctrl+X", disabled: needsNotes, run: () => clipboard("cut") },
      { label: "复制 · Ctrl+C", disabled: needsNotes, run: () => clipboard("copy") },
      { label: "粘贴到播放头 · Ctrl+V", disabled: !clipboard.hasContent(), run: () => clipboard("paste") },
      { label: `${t("quantizeNotes")} · Q`, disabled: needsNotes, run: quantizeSelected },
      { label: "和弦变奏…", disabled: !canVaryChord(), run: () => varyChord(trigger || canvas) },
      { label: "音符属性…", disabled: !canEditNote(), run:() => editNote(trigger || canvas) },
      { label: "演奏表情…", disabled: needsNotes, run:performanceLane.open },
      { label: "上移八度 · Shift+↑", disabled: needsNotes, run: () => action("transpose-up") },
      { label: "下移八度 · Shift+↓", disabled: needsNotes, run: () => action("transpose-down") },
      { label: "增大力度", disabled: needsNotes, run: () => action("velocity-up") },
      { label: "减小力度", disabled: needsNotes, run: () => action("velocity-down") },
      { label: "取消选择 · Esc", disabled: needsNotes, run: clearSelection },
      { label: "删除 · Delete", disabled: needsNotes, danger: true, run: () => action("delete") },
    ], trigger);
  }
  function bind() {
    const renderLength=bindNoteLength(length,panel.querySelector("#roll-custom-length"),{
      grid:controller.grid,
      read:()=>noteWriting.value.length, write:value=>noteWriting.update({length:value}),
    });
    function translate() {
      renderLength();
      length.title = t("rollLengthHint");
      snap.title = t("rollSnapHint");
      quantize.title = t("quantizeHint");
      operations.title = t("rollNoteTools");
      operations.setAttribute("aria-label", operations.title);
      const closeButton = panel.querySelector("#close-editor");
      closeButton.title = t("rollClose");
      closeButton.setAttribute("aria-label", closeButton.title);
    }
    translate(); onLocaleChange(translate);
    snap.setAttribute("aria-pressed", String(noteWriting.value.snap));
    snap.addEventListener("click", () => {
      noteWriting.update({ snap: !noteWriting.value.snap });
      snap.setAttribute("aria-pressed", String(noteWriting.value.snap));
    });
    canvas.addEventListener("pointerdown", controller.handlePointerDown);
    canvas.addEventListener("pointermove", controller.handlePointerMove);
    canvas.addEventListener("pointerup", controller.handlePointerUp);
    canvas.addEventListener("pointercancel", controller.cancelInteraction);
    canvas.addEventListener("lostpointercapture", controller.releaseInteraction);
    window.addEventListener("blur", controller.cancelInteraction);
    window.addEventListener("keydown", controller.updateModifier);
    window.addEventListener("keyup", controller.updateModifier);
    canvas.addEventListener("mousedown", controller.handlePointerDown);
    canvas.addEventListener("mousemove", controller.handlePointerMove);
    window.addEventListener("mouseup", controller.handlePointerUp);
    canvas.addEventListener("click", controller.handleClickFallback);
    canvas.addEventListener("dblclick", controller.addNote);
    canvas.addEventListener("wheel", controller.handleWheel, { passive: false });
    canvas.addEventListener("contextmenu", openOperations);
    operations.addEventListener("click", event => openOperations(event, operations));
    quantize.addEventListener("click", () => void quantizeSelected());
    panel.querySelector("#close-editor").addEventListener("click", close);
    panel.querySelector("#roll-drum-steps").addEventListener("click", closeMenu);
    for (const details of panel.querySelectorAll("[data-roll-menu]")) {
      overlays.set(details.dataset.rollMenu, bindDetailsOverlay(details, details.querySelector(".roll-tool-menu"), {align:"end"}));
    }
    const viewTrigger = panel.querySelector('[data-roll-menu="view"] > summary');
    for (const button of panel.querySelectorAll("[data-view]")) {
      button.addEventListener("click", () => {
        controller.runViewAction(button.dataset.view);
        overlays.get("view").close();
        viewTrigger.focus({preventScroll:true});
      });
    }
  }
  function render() {
    const clip = currentClip();
    const hint = panel.querySelector("#roll-first-note");
    title.textContent = clip?.name || "未打开片段";
    const track = trackFor(clip?.track_id);
    const name = track?.name || "钢琴卷帘";
    if (trackName.textContent !== name) trackName.textContent = name;
    const notes = selectedNotes(clip);
    const count = notes.length;
    const showSelectionTools = Boolean(clip && count && canEdit());
    performanceLane.render(showSelectionTools, clip?.clip_id);
    quantize.hidden = operations.hidden = !showSelectionTools;
    quantize.disabled = !showSelectionTools;
    const label = count ? `已选 ${count} 个音符` : "";
    selected.hidden = !count;
    if (selected.textContent !== label) selected.textContent = label;
    const bars = count >= 3 && !isDrumTrack(track) ? selectionChordsByBar(notes, getTimeline().meterAt) : [];
    const recognized = bars.find(item => item.label);
    const fallback = "未识别和弦";
    let chordLabel = bars.length ? recognized?.label || fallback : "";
    if (recognized && bars.length > 1) {
      chordLabel = `第 ${recognized.bar} 小节 · ${chordLabel}（共 ${bars.length} 小节）`;
    }
    const chordTitle = bars.length > 1
      ? bars.map(({bar, label}) => `第 ${bar} 小节：${label || fallback}`).join("\n")
      : chordLabel;
    chord.hidden = !chordLabel;
    if (chord.textContent !== chordLabel) chord.textContent = chordLabel;
    if (chord.title !== chordTitle) chord.title = chordTitle;
    chord.toggleAttribute("data-unrecognized", Boolean(bars.length && !recognized));
    hint.hidden = !clip || Boolean(clip.notes?.length) || !canEdit();
    if (!canEdit() || !clip) menu.close();
  }
  return { bind, render, closeMenu };
}
