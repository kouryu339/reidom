export const MIN_NOTE_BEATS = 1/32;
export const noteGridOptions = [
  [1,"1/4"], [.5,"1/8"], [1/3,"1/8T"], [.25,"1/16"], [1/6,"1/16T"], [.125,"1/32"],
];

export function setNoteGridOptions(select,value,english=false) {
  select.replaceChildren(...noteGridOptions.map(([step,label])=>new Option(
    label.endsWith("T") ? label + (english ? " · Triplet" : " · 三连音") : label, String(step))));
  select.value=String(value);
  if (!select.value) select.value="0.25";
}

// Input is in quarter-note beats. Keep fractions as numbers rather than
// rounding each note to a displayed number of decimal places.
export function parseBeatLength(input) {
  const raw=String(input ?? "").trim();
  const fraction=/^(\d{1,9})\s*\/\s*(\d{1,9})$/.exec(raw);
  const number=fraction ? Number(fraction[1])/Number(fraction[2]) :
    /^(?:\d{1,9}(?:[.,]\d{0,12})?|[.,]\d{1,12})$/.test(raw) ? Number(raw.replace(",",".")) : NaN;
  return number>=MIN_NOTE_BEATS && number<=100000 ? number : null;
}

export function lastGridStart(duration,grid) {
  return Math.max(0,Math.floor((duration-MIN_NOTE_BEATS)/grid+1e-8)*grid);
}

// Work in screen pixels so zoom changes precision, not the strength of the magnet.
export function magneticDelta(anchor, raw, grid, pixels, free = false) {
  if (free || raw === 0) return raw;
  const target = anchor + raw, tick = Math.round(target / grid) * grid;
  return Math.abs(tick - target) <= Math.min(6 / pixels, grid / 4) + 1e-10 ? tick - anchor : raw;
}

export const isDragLength = value => typeof value === "string" && value.startsWith("drag:");
export function noteLength(length,grid) {
  if (isDragLength(length)) {
    const beats = Number(length.slice(5));
    return Number.isFinite(beats) && beats >= MIN_NOTE_BEATS && beats <= 100000 ? beats : grid;
  }
  return length==="grid" ? grid : parseBeatLength(length) ?? grid;
}
