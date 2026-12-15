import assert from "node:assert/strict";
import { createMusicAudition } from "../apps/studio-web/src/features/assistant/music-audition.js";

const voices=[];
let disconnects=0;
const ramp={setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){}};
const node=()=>({connect:target=>target,disconnect(){ disconnects++; }});
globalThis.AudioContext=class {
  currentTime=100;
  destination=node();
  async resume() {}
  async suspend() {}
  async close() {}
  createGain() { return {...node(),gain:{...ramp}}; }
  createDynamicsCompressor() { return node(); }
  createOscillator() {
    const voice={};
    voices.push(voice);
    return {...node(),frequency:ramp,start:value=>{voice.start=value;},stop:value=>{voice.end=value;}};
  }
};
const audition=createMusicAudition();
const draft={source:"draft",instrument:"piano",view:"notes",bars:1,meter:{numerator:4,denominator:4},tempo:120,hits:[],
  notes:[{pitch:45,start_beats:0,duration_beats:.25},{pitch:60,start_beats:1,duration_beats:2}]};
let frame;
try {
  await audition.play(draft,seconds=>{frame=seconds;},{startBeat:2});
  assert.equal(frame,1,"initial preview frame uses the requested offset");
  assert.equal(voices.length,1,"ignore expired notes but resume notes that overlap the new position");
  assert.equal(voices[0].start,100.04);
  assert.ok(Math.abs(voices[0].end-100.55)<1e-8);
  await audition.play(draft);
  assert.equal(disconnects,2,"seeking retires the previous preview output and compressor");
} finally { audition.dispose(); }
console.log("PASS: independent preview seeks to its offset and releases the previous audio graph");
