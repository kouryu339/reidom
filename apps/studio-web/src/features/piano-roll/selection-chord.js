const pitchNames = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
const chordTypes = [
  ["", "大三和弦", [0, 4, 7]],
  ["m", "小三和弦", [0, 3, 7]],
  ["dim", "减三和弦", [0, 3, 6]],
  ["aug", "增三和弦", [0, 4, 8]],
  ["sus2", "挂二和弦", [0, 2, 7]],
  ["sus4", "挂四和弦", [0, 5, 7]],
  ["7", "属七和弦", [0, 4, 7, 10]],
  ["maj7", "大七和弦", [0, 4, 7, 11]],
  ["m7", "小七和弦", [0, 3, 7, 10]],
  ["m7♭5", "半减七和弦", [0, 3, 6, 10]],
  ["dim7", "减七和弦", [0, 3, 6, 9]],
  ["6", "大六和弦", [0, 4, 7, 9]],
  ["m6", "小六和弦", [0, 3, 7, 9]],
];
const beatEpsilon = 1e-8;

export function selectionChordLabel(notes, allowBroken = false) {
  if (notes.length < 3) return "";

  const pitches = new Set();
  let latestStart = -Infinity;
  let earliestEnd = Infinity;
  let bassPitch = Infinity;
  for (const { pitch, start_beats, duration_beats } of notes) {
    if (!Number.isInteger(pitch) || pitch < 0 || pitch > 127 ||
        !Number.isFinite(start_beats) || !Number.isFinite(duration_beats) || duration_beats <= beatEpsilon) return "";
    pitches.add(pitch % 12);
    bassPitch = Math.min(bassPitch, pitch);
    latestStart = Math.max(latestStart, start_beats);
    earliestEnd = Math.min(earliestEnd, start_beats + duration_beats);
    if (pitches.size > 4) return "";
  }
  if (pitches.size < 3) return "";

  const simultaneous = earliestEnd - latestStart > beatEpsilon;
  const sequence = !simultaneous && allowBroken ? [...notes].sort((a, b) => a.start_beats - b.start_beats) : [];
  if (!simultaneous && (!sequence.length || sequence.some((note, i) => i > 0 &&
    note.start_beats + beatEpsilon < sequence[i - 1].start_beats + sequence[i - 1].duration_beats))) return "";

  const bass = simultaneous ? bassPitch % 12 : null;
  const first = bass ?? sequence[0].pitch % 12;
  const roots = [first, ...[...pitches].sort((a, b) => a - b).filter(root => root !== first)];
  const matches = [];
  for (const root of roots) {
    for (const [suffix, name, intervals] of chordTypes) {
      if (intervals.length !== pitches.size || !intervals.every(interval => pitches.has((root + interval) % 12))) continue;
      const symbol = pitchNames[root] + suffix + (bass !== null && root !== bass ? "/" + pitchNames[bass] : "");
      matches.push({ symbol, name });
    }
  }
  if (!matches.length) return "";
  if (!simultaneous) {
    return "分解候选：" + (matches.length === 1
      ? `${matches[0].symbol} ${matches[0].name}`
      : matches.map(match => match.symbol).join(" 或 "));
  }
  if (matches.length === 1) return `${matches[0].symbol} ${matches[0].name}`;
  return "可能：" + matches.map(match => match.symbol).join(" 或 ");
}

export function selectionChordsByBar(notes, meterAt) {
  if (notes.length < 3) return [];
  const bars = new Map();
  for (const note of notes) {
    if (!Number.isFinite(note.start_beats)) continue;
    const { number } = meterAt(note.start_beats);
    if (!bars.has(number)) bars.set(number, []);
    bars.get(number).push(note);
  }
  // A chord that is actually sounding together can be strummed over a bar line.
  if (bars.size > 1) {
    const label = selectionChordLabel(notes);
    if (label) return [{ bar: Math.max(...bars.keys()), label }];
  }
  return [...bars].sort(([a], [b]) => a - b).map(([bar, group]) => ({
    bar, label: selectionChordLabel(group, true),
  }));
}
