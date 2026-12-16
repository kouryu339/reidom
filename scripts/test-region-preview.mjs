import { followStart } from '../apps/studio-web/src/shared/playback-follow.js';
import assert from 'node:assert/strict';
import { regionPreviewBars } from '../apps/studio-web/src/features/arrangement/region-preview.js';

const clip = {start_beats: 16, duration_beats: 8, notes: [
  {pitch: 60, start_beats: 17, duration_beats: 0.5},
  {pitch: 64, start_beats: 20, duration_beats: 1},
]};
const before = structuredClone(clip);
const original = regionPreviewBars(clip, 32);
assert.match(original, /left:32\.000px;.*width:16\.000px/);
assert.match(original, /left:128\.000px;.*width:32\.000px/);
assert.equal(regionPreviewBars({...clip, duration_beats: 16}, 32), original);
assert.equal(regionPreviewBars({...clip, duration_beats: 2}, 32), original);
assert.match(regionPreviewBars(clip, 64), /left:64\.000px;.*width:32\.000px/);
assert.equal(regionPreviewBars({start_beats: 0, notes: []}, 32), '');
assert.match(regionPreviewBars({start_beats: 16, notes: [
  {pitch: 0, start_beats: 15, duration_beats: 2},
]}, 32), /left:-32\.000px;.*width:64\.000px/);
assert.deepEqual(clip, before);
const long = {start_beats:0,notes:Array.from({length:480},(_,i)=>({pitch:60+i%12,start_beats:i/2,duration_beats:0.25}))};
const dense = regionPreviewBars(long, 32);
assert.equal(dense.match(/M/g).length, 480);
assert.match(dense,/M7664\.000 /);
assert.equal(followStart(90,89.9,0,100),72);
assert.equal(followStart(91,90.9,0,100),undefined);
assert.equal(followStart(0,91,72,100),0);
assert.equal(followStart(150,undefined,0,100),132);
assert.equal(followStart(50,49,0,100),undefined);
console.log('PASS: clip length does not stretch preview timing; timeline zoom does; crop/empty/low-note handling; source unchanged');
