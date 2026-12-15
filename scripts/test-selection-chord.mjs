import assert from "node:assert/strict";
import test from "node:test";
import { isDrumTrack } from "../apps/studio-web/src/features/audio/instrument-catalog.js";
import { selectionChordLabel, selectionChordsByBar } from "../apps/studio-web/src/features/piano-roll/selection-chord.js";
import { createTimelineMap } from "../apps/studio-web/src/shared/musical-time.js";

const notes = (pitches, start = () => 0) => pitches.map((pitch, i) => ({
  pitch, start_beats: start(i), duration_beats: 1,
}));

test("octave doublings and strums still identify a shared A major chord", () => {
  assert.equal(selectionChordLabel(notes([57, 61, 64, 69], i => i / 16)), "A 大三和弦");
  assert.equal(selectionChordLabel(notes([69, 64, 61, 57])), "A 大三和弦");
});

test("a unique chord shows its bass, including inversions", () => {
  assert.equal(selectionChordLabel(notes([61, 64, 69])), "A/C♯ 大三和弦");
  assert.equal(selectionChordLabel(notes([64, 69, 73])), "A/E 大三和弦");
  assert.equal(selectionChordLabel(notes([57, 60, 64])), "Am 小三和弦");
  assert.equal(selectionChordLabel(notes([57, 61, 64, 67])), "A7 属七和弦");
});

test("the same pitch classes may have multiple chord names", () => {
  assert.equal(selectionChordLabel(notes([48, 52, 55, 57])), "可能：C6 或 Am7/C");
  assert.equal(selectionChordLabel(notes([45, 48, 52, 55])), "可能：Am7 或 C6/A");
  assert.equal(selectionChordLabel(notes([48, 50, 55])), "可能：Csus2 或 Gsus4/C");
});

test("sequential, incomplete, unsupported, and invalid selections get no chord", () => {
  assert.equal(selectionChordLabel(notes([57, 61, 64], i => i)), "");
  assert.equal(selectionChordLabel(notes([57, 61, 64], i => i * .5)), "");
  assert.equal(selectionChordLabel(selectionWithDetachedDoubling()), "");
  assert.equal(selectionChordLabel(notes([57, 61, 69])), "");
  assert.equal(selectionChordLabel(notes([60, 61, 62, 63])), "");
  assert.equal(selectionChordLabel(notes([57, 61, 64, 68, 71])), "");
  assert.equal(selectionChordLabel(notes([57, 61, NaN])), "");
  assert.equal(selectionChordLabel([]), "");
});

function selectionWithDetachedDoubling() {
  return notes([57, 61, 64, 69], i => i === 3 ? 2 : 0);
}

test("built-in drum aliases and starter drum samples are percussion", () => {
  assert.equal(isDrumTrack({ instrument:"drum-kit" }), true);
  assert.equal(isDrumTrack({ instrument_ref:"starter.drums" }), true);
  assert.equal(isDrumTrack({ instrument_ref:"starter.piano" }), false);
});

const { meterAt } = createTimelineMap([{ start_beats:0, bpm:120 }], [
  { start_beats:0, numerator:4, denominator:4 },
  { start_beats:4, numerator:6, denominator:8 },
]);

test("sequential notes are matched per project bar, including a meter change", () => {
  const broken = [...notes([58, 61, 65, 68], i => i), ...notes([53, 57, 60], i => 4 + i)].reverse();
  assert.deepEqual(selectionChordsByBar(broken, meterAt), [
    { bar:1, label:"分解候选：B♭m7 或 C♯6" },
    { bar:2, label:"分解候选：F 大三和弦" },
  ]);
  assert.deepEqual(selectionChordsByBar(notes([57, 61, 64], i => 6 + i), meterAt), [
    { bar:2, label:"" },
    { bar:3, label:"" },
  ]);
});

test("strums over bar lines remain chords, but successive overlapping notes do not", () => {
  assert.deepEqual(selectionChordsByBar(notes([57, 61, 64], i => 3.75 + i / 4), meterAt), [
    { bar:2, label:"A 大三和弦" },
  ]);
  assert.deepEqual(selectionChordsByBar(notes([57, 61, 64], i => i / 2), meterAt), [
    { bar:1, label:"" },
  ]);
});
