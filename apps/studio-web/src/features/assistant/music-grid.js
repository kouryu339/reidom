import { locale, t } from "../../shared/i18n.js";
import { lastGridStart } from "../../shared/note-time.js";
import { draftBar, DRUM_LANES } from "./music-material.js";

const chromatic = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
const isBlack = pitch => [1, 3, 6, 8, 10].includes(pitch % 12);
const gutter = 72, ruler = 46;
const palette = {
  base: "#edf0f1", head: "#f7f9fa", line: "#e9edef", beat: "#cbd5d9", bar: "#92a5ae",
  text: "#52605b", light: "#243b36", black: "#f1f4f6", white: "#fff",
  key: "#fff", keyBlack: "#52636d", mint: "#185c51", dim: "#318877",
};

export function draftRows(draft, floor = 48) {
  if (draft.view === "rhythm") {
    const labels = { hihat:"draftHat", snare:"draftSnare", kick:"draftKick", hit:"draftHit" };
    return (draft.instrument === "drums" ? DRUM_LANES : [{ id: "hit" }])
      .map(row => ({ ...row, label:t(labels[row.id]), height: 50 }));
  }
  return Array.from({ length: 36 }, (_, i) => floor + 35 - i).map(pitch => ({
    id: pitch, pitch, label: `${chromatic[pitch % 12]}${Math.floor(pitch / 12) - 1}`,
    black: isBlack(pitch), height: isBlack(pitch) ? 13 : 19,
  }));
}

export function draftLayout(draft, width, floor) {
  const duration = draftBar(draft) * draft.bars;
  const pixels = Math.min((4096 - gutter) / duration, Math.max(8 / draft.grid, (width - gutter) / duration));
  let y = ruler;
  const rows = draftRows(draft, floor).map(row => {
    const located = { ...row, y };
    y += row.height;
    return located;
  });
  return { rows, pixels, duration, width: Math.ceil(gutter + pixels * duration), height: y, gutter, ruler };
}

export function gridPoint(layout, draft, x, y) {
  const row = layout.rows.find(entry => y >= entry.y && y < entry.y + entry.height);
  if (!row) return null;
  const beat = (x - gutter) / layout.pixels;
  const start = Math.floor((beat + 1e-8) / draft.grid) * draft.grid;
  return { row, beat, start: Math.max(0, Math.min(start, lastGridStart(layout.duration,draft.grid))) };
}

export function paintDraft(canvas, layout, draft, { cursor, selected, live=[], ghost, resizing, guide, top = 0 } = {}) {
  const scale = Math.min(2, globalThis.devicePixelRatio || 1);
  const width = Math.round(layout.width * scale), height = Math.round(layout.height * scale);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width; canvas.height = height;
    canvas.style.width = layout.width + "px"; canvas.style.height = layout.height + "px";
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  const { rows, pixels, duration } = layout;
  const x = beat => gutter + beat * pixels;
  ctx.fillStyle = palette.base; ctx.fillRect(0, 0, layout.width, layout.height);
  ctx.font = "11px system-ui"; ctx.textBaseline = "middle";
  for (const row of rows) {
    ctx.fillStyle = row.black ? palette.black : palette.white;
    ctx.fillRect(gutter, row.y, layout.width - gutter, row.height - .8);
    ctx.fillStyle = row.black ? palette.keyBlack : palette.key;
    ctx.fillRect(0, row.y, row.black ? gutter - 14 : gutter - 1, row.height - 1);
    ctx.fillStyle = row.black ? "#fff" : "#274136";
    ctx.fillText(row.label, 8, row.y + row.height / 2);
  }
  const unit = 4 / draft.meter.denominator;
  const bar = draftBar(draft);
  const line = (at, color, top, size) => {
    ctx.fillStyle = color;
    ctx.fillRect(Math.floor(x(at)), top, size, layout.height - top);
  };
  for (let tick=0; tick*draft.grid<duration-1e-8; tick++) line(tick*draft.grid, palette.line, ruler, 1);
  for (let at = 0; at < duration; at += unit) {
    const index = Math.round(at / unit), first = index % draft.meter.numerator === 0;
    line(at, first ? palette.bar : palette.beat, ruler, first ? 2 : 1);
  }
  const drawEvent = (event, preview) => {
    const row = rows.find(entry => entry.id === (draft.view === "notes" ? event.pitch : event.lane));
    if (!row) return;
    const left = x(event.start_beats) + 1;
    const width = Math.max(3, (event.duration_beats || draft.grid) * pixels - 2);
    ctx.fillStyle = preview || event.id === selected || event.velocity >= 105 ? palette.mint : palette.dim;
    ctx.globalAlpha = preview ? .65 : 1;
    ctx.beginPath();
    ctx.roundRect(left, row.y + 2, width, row.height - 4, 2);
    ctx.fill();
    if (event.id === selected && width > 8) {
      ctx.fillStyle = palette.base; ctx.fillRect(left + width - 5, row.y + 5, 2, row.height - 10);
    }
    ctx.globalAlpha = 1;
  };
  const notes = draft.view === "notes" ? draft.notes : draft.hits;
  notes.filter(event => event.id !== ghost?.id).forEach(event => drawEvent(event, false));
  for (const event of live) drawEvent(event,true);
  if (ghost) {
    drawEvent(ghost, true);
    if (Number.isFinite(guide)) line(guide, palette.mint, top + ruler, 1);
    if (resizing) {
      const row = rows.find(entry => entry.pitch === ghost.pitch);
      const label = Number(ghost.duration_beats.toFixed(3)) + (locale()==="en" ? " beats" : " 拍");
      const width = ctx.measureText(label).width + 12;
      const left = Math.max(gutter, Math.min(layout.width - width, x(ghost.start_beats + ghost.duration_beats) + 4));
      const y = Math.max(top + ruler, row.y - 20);
      ctx.fillStyle = palette.light; ctx.fillRect(left,y,width,18);
      ctx.fillStyle = palette.white; ctx.fillText(label,left+6,y+9);
    }
  }
  if (cursor) {
    const row = rows.find(entry => entry.id === cursor.row);
    if (row) {
      ctx.strokeStyle = palette.light; ctx.setLineDash([3, 3]);
      ctx.strokeRect(x(cursor.start) + 2, row.y + 1, Math.max(5, draft.grid * pixels - 4), row.height - 3);
      ctx.setLineDash([]);
    }
  }
  ctx.fillStyle = palette.head; ctx.fillRect(0, top, layout.width, ruler);
  ctx.fillStyle = palette.text; ctx.fillText(t(draft.view === "notes" ? "draftPitchAxis" : "draftBeat"), 10, top + 21);
  for (let at = 0; at < duration; at += unit) {
    const index = Math.round(at / unit), first = index % draft.meter.numerator === 0;
    ctx.fillStyle = first ? palette.bar : palette.beat;
    ctx.fillRect(Math.floor(x(at)), top + (first ? 0 : 25), first ? 2 : 1, first ? ruler : 21);
    ctx.fillStyle = first ? palette.light : palette.text;
    if (pixels * unit >= 12 || first) ctx.fillText(String(index % draft.meter.numerator + 1), x(at) + 5, top + 35);
  }
  for (let i = 0; i < draft.bars; i++) {
    ctx.fillStyle = palette.light; ctx.fillText(t("draftBarNumber").replace("{n}", i + 1), x(i * bar) + 7, top + 15);
  }
}
