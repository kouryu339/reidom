import assert from "node:assert/strict";
import { createTimelineMap, positionAtBeat, beatAtPosition } from "../apps/studio-web/src/shared/musical-time.js";

const tempos = [{start_beats:0,bpm:120},{start_beats:8,bpm:60},{start_beats:14,bpm:180}];
const meters = [{start_beats:0,numerator:4,denominator:4},
  {start_beats:8,numerator:6,denominator:8},{start_beats:14,numerator:7,denominator:8}];
const map = createTimelineMap(tempos,meters);
assert.equal(map.secondsAt(11),7);
assert.equal(map.beatAtSeconds(7),11);
assert.equal(map.secondsAt(9)-map.secondsAt(7),1.5);
assert.equal(map.positionAt(14),"005.1.1");
assert.equal(map.positionAt(8),"003.1.1");
assert.equal(map.positionAt(13.875),"004.6.4");
assert.equal(map.beatAtPosition("004.6.1"),13.5);
assert.equal(map.tempoAt(8),60);
assert.equal(map.meterAt(13.75).start,11);
assert.deepEqual(map.ticks(7.75,9).map(({at,bar,beat,change})=>[at,bar,beat,change]),
  [[8,3,1,true],[8.5,3,2,false],[9,3,3,false]]);
for (let i=0;i<1000;++i) {
  const beat=i*.125;
  assert.ok(Math.abs(map.beatAtSeconds(map.secondsAt(beat))-beat)<1e-10);
  if (beat>=8 || i%2===0) assert.equal(map.beatAtPosition(map.positionAt(beat)),beat);
}
for (const meter of meters) {
  const signature={...meter,start_beats:0};
  const fixed=createTimelineMap(tempos,[signature]);
  for (let i=0;i<96;++i) {
    const beat=i*.125;
    const position=positionAtBeat(beat,signature);
    assert.equal(fixed.positionAt(beat),position);
    assert.equal(fixed.beatAtPosition(position),beatAtPosition(position,signature));
  }
}
assert.throws(()=>createTimelineMap(tempos,[meters[0],{...meters[1],start_beats:6}]),/小节/);
assert.throws(()=>createTimelineMap([{start_beats:0,bpm:0}],meters),/BPM/);
assert.throws(()=>createTimelineMap([tempos[0],tempos[1],tempos[1]],meters),/递增/);
assert.throws(()=>createTimelineMap(tempos,[{...meters[0],denominator:6}]),/拍号/);
assert.throws(()=>createTimelineMap([],meters),/第 0 拍/);
console.log("PASS: step-tempo round trips, cross-meter bars, boundaries and fixed-meter compatibility");
