import assert from "node:assert/strict";
import { peakPercent } from "../apps/studio-web/src/features/audio/audio-feedback.js";
import { positionFromBeat } from "../apps/studio-web/src/features/arrangement/song-structure.js";

assert.equal(peakPercent(0), 0);
assert.equal(peakPercent(0.001), 0);
assert.equal(peakPercent(1), 100);
assert.equal(peakPercent(2), 100);
assert.equal(peakPercent(Number.NaN), 0);
assert.ok(Math.abs(peakPercent(0.1) - 66.6666667) < 0.001);
assert.equal(positionFromBeat(0, 4), "1.1.1");
assert.equal(positionFromBeat(7.5, 4), "2.4.3");
assert.equal(positionFromBeat(5.75, 3, 8), "2.6.3");
assert.equal(positionFromBeat(3.5, 3.5, 8), "2.1.1");
console.log("PASS: meter scale and 4/4, 6/8, 7/8 transport display math");
