import assert from "node:assert/strict";
import { lastGridStart, parseBeatLength } from "../apps/studio-web/src/shared/note-time.js";
import { createPianoRollController } from "../apps/studio-web/src/features/piano-roll/piano-roll-controller.js";
import { createNoteWritingPreferences, noteDisplaySpan, noteEditBounds, noteGestureDelta, noteGridLayout, notePlacement } from "../apps/studio-web/src/features/piano-roll/note-writing.js";

const entries = new Map();
const storage = { getItem: key => entries.get(key), setItem: (key, data) => entries.set(key, data) };
const preferences = createNoteWritingPreferences(storage);
assert.deepEqual(preferences.value, { snap: true, length: "grid" });
preferences.update({ length: "2", snap: false });
assert.deepEqual(createNoteWritingPreferences(storage).value, { snap: false, length: "2" });
assert.deepEqual(createNoteWritingPreferences({ getItem: () => "broken JSON" }).value, { snap: true, length: "grid" });
preferences.update({ snap: true });

const clip = { clip_id: "clip", track_id: "keys", start_beats: 4, duration_beats: 4, notes: [
  { note_id: "a", start_beats: 4.125, duration_beats: 0.5, pitch: 60, velocity: 70 },
  { note_id: "b", start_beats: 5, duration_beats: 0.25, pitch: 64, velocity: 80 },
] };
assert.deepEqual(notePlacement(clip, 7.94, "2", 0.25, true), { start_beats: 7.75, duration_beats: 0.25 });
assert.deepEqual(notePlacement(clip, 4.13, "2", 0.25, false), { start_beats: 4.13, duration_beats: 2 });
assert.deepEqual(notePlacement(clip, 4.13, "grid", 0.5, true), { start_beats: 4, duration_beats: 0.5 });
assert.equal(notePlacement(clip, 8, "grid", 0.5, true), null);
assert.equal(notePlacement(clip, 3.99, "grid", 0.5, true), null);
assert.deepEqual(notePlacement({ start_beats: 4.1, duration_beats: 0.125 }, 4.125, "2", 1, true), {
  start_beats: 4.125, duration_beats: (4.1 + 0.125) - 4.125,
});

assert.equal(parseBeatLength("1/3"),1/3);
assert.equal(parseBeatLength("0,18"),.18);
assert.equal(parseBeatLength("1/0"),null);
assert.equal(parseBeatLength("0.001"),null);
assert.ok(Math.abs(lastGridStart(2.5, 1/3)-7/3)<1e-12);
for (const start of [4,4+1/3,4+2/3]) {
  const placed=notePlacement(clip,start+.01,"0.18",1/3,true);
  assert.ok(Math.abs(placed.start_beats-start)<1e-12);
  assert.equal(placed.duration_beats,.18);
}
preferences.update({length:"1/3"});
assert.equal(createNoteWritingPreferences(storage).value.length,"1/3");
preferences.update({length:"2"});

const bounds = noteEditBounds(clip, ["a", "b"]);
const gesture = { start: { x: 0, y: 0 }, grid: 0.25, type: "note-drag", bounds, metrics: {
  rollWidth: 400, visibleDuration: 4, pitchSpan: 24, rollHeight: 240,
} };
assert.deepEqual(noteGestureDelta(gesture, { x: -400, y: -900 }, true), { delta_beats: -0.125, delta_pitch: 63 });
assert.equal(noteGestureDelta(gesture, { x: 19, y: 0 }, false).delta_beats, 0.25);
assert.equal(noteGestureDelta(gesture, { x: 12, y: 0 }, false).delta_beats, .12);
const late = {...gesture, hit:{start_beats:.02,duration_beats:1/3}};
assert.equal(noteGestureDelta(late,{x:0,y:10},false).delta_beats,0);
assert.equal(noteGestureDelta(late,{x:22,y:0},false).delta_beats,.25-.02);
assert.equal(noteGestureDelta({...late,type:"note-resize"},{x:14,y:0},false).delta_beats,.5-(.02+1/3));
assert.equal(notePlacement(clip,clip.start_beats,"drag:0.18",.25,true).duration_beats,.18);
assert.equal(noteGestureDelta(gesture, { x: 19, y: 0 }, true).delta_beats, 0.19);
assert.equal(noteGestureDelta({ ...gesture, type:"note-resize" }, { x:-400, y:0 }, true).delta_beats, -0.21875);
assert.equal(noteEditBounds({ ...clip, notes: [{ ...clip.notes[0], start_beats: 3.75 }] }, ["a"]).firstMove, 0);
assert.equal(noteGridLayout(128).velocityHeight, 0);
assert.ok(noteGridLayout(320).rollHeight / noteGridLayout(320).pitchCount >= 8);
const scale = { left:76, rollWidth:400, visibleStartBeat:0, visibleEndBeat:4, visibleDuration:4 };
const legato = noteDisplaySpan({start_beats:0,duration_beats:1},scale);
const adjacent = noteDisplaySpan({start_beats:1,duration_beats:1},scale);
assert.equal(legato.x + legato.width,adjacent.x,"hit regions share the exact compositional boundary");
assert.equal(adjacent.paintX - legato.paintX - legato.paintWidth,5,"adjacent bars leave a real visual seam");
const tiny = noteDisplaySpan({start_beats:1,duration_beats:1/32},{...scale,rollWidth:60});
assert.ok(tiny.paintWidth > 0 && tiny.paintWidth < tiny.width,"very short notes never paint beyond their end");
const clipped = noteDisplaySpan({start_beats:-1,duration_beats:6},scale);
assert.equal(clipped.endsHere,false);
assert.equal(clipped.paintX,scale.left);
assert.equal(clipped.paintWidth,scale.rollWidth,"a viewport boundary must not look like a note ending");

// Exercise the real controller without a WebView or native build.
globalThis.Option = class { constructor(label, value) { Object.assign(this, { label, value }); } };
const control = { append() {}, setAttribute() {} };
globalThis.document = { querySelector: () => ({ ...control }) };
globalThis.window = { devicePixelRatio: 1, setTimeout, clearTimeout };
const noop = () => {};
const context = new Proxy({ createLinearGradient: () => ({ addColorStop: noop }) }, {
  get: (target, key) => target[key] ?? noop,
});
let height = 420;
const canvas = {
  getContext: () => context,
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height }),
  offsetParent: {}, dataset: {},
};
const playhead = { style:{}, hidden:true };
const state = {
  project: { project_id: "piece", revision: 1, tracks: [{ track_id:"keys" }], clips:[clip], transport: {} },
  editorOpen: true, editorClipId: clip.clip_id,
  view: { zoomX: 1, scrollBeat: 0, pitchTop: 76, visiblePitches: 33 },
};
const applied = [];
let manual = true;
let picked = ["a","b"];
const roll = createPianoRollController({
  state, elements: { canvas, playhead, gridSelect:{ value:0.25 } }, getClip:()=>clip,
  canEdit:()=>manual, noteWriting:preferences, getProjectEndBeat:()=>12,
  getSelectedNoteIds:()=>picked,
  executeCommand:async (type, payload) => {
    const value = typeof payload === "function" ? payload() : payload;
    applied.push([type, value]);
    if (type === "selection.set") picked = value.note_ids;
    return true;
  },
  helpers: { clamp:(val,low,high)=>Math.min(high,Math.max(low,val)), noteName: String, roundRect:noop, trackColor:()=>"#abc" },
});
const input = (type, x, y, altKey = false) => ({
  type, clientX:x, clientY:y, pointerId:7, button:0, altKey, preventDefault:noop,
});
roll.render();
assert.ok(state.rollMetrics.velocityHeight > 0);
const originalRegions = state.noteHitRegions;
state.noteHitRegions = [{...originalRegions[0],x:150,y:60,width:2,height:8,endsHere:true}];
roll.handlePointerDown(input("pointerdown",154,63));
assert.equal(state.interaction.type,"note-resize","a short tail is reachable on empty space");
roll.cancelInteraction();
state.noteHitRegions = [{...originalRegions[0],x:150,y:60,width:2,height:8,endsHere:true},
  {...originalRegions[0],x:152,y:60,width:15,height:8,endsHere:true}];
roll.handlePointerDown(input("pointerdown",154,63));
assert.equal(state.interaction.type,"note-drag","adjacent note body wins over tail slop");
roll.cancelInteraction();
roll.render();
const a = state.noteHitRegions.find(note => note.note_id === "a");
const dx = state.rollMetrics.rollWidth / state.rollMetrics.visibleDuration * 0.2;
roll.handlePointerDown(input("pointerdown", a.x + 1, a.y + 1));
assert.equal(state.interaction.type, "note-drag", "selected notes must not hijack the drag into velocity");
roll.handlePointerMove(input("pointermove", a.x + 1 + dx, a.y + 1, true));
await roll.handlePointerUp(input("pointerup", a.x + 1 + dx, a.y + 1, true));
assert.equal(applied[0][0],"notes.move");
assert.deepEqual(applied[0][1].note_ids,["a","b"]);
assert.ok(Math.abs(applied[0][1].delta_beats - 0.2) < 1e-10);

const velocityY = state.rollMetrics.velocityTop + 1;
roll.handlePointerDown(input("pointerdown", a.x, velocityY));
await roll.handlePointerUp(input("pointerup", a.x, velocityY));
assert.equal(applied.at(-1)[0],"notes.velocity");
assert.ok(Number.isFinite(applied.at(-1)[1].velocity));

const xAt = beat => state.rollMetrics.left + (beat - state.rollMetrics.visibleStartBeat) / state.rollMetrics.visibleDuration * state.rollMetrics.rollWidth;
await roll.addNote(input("dblclick", xAt(7.94), state.rollMetrics.top + 1));
assert.equal(applied.at(-1)[0],"notes.add");
assert.equal(applied.at(-1)[1].duration_beats,0.25);
const count = applied.length;
await roll.addNote(input("dblclick", xAt(7.94), velocityY));
manual = false;
await roll.addNote(input("dblclick", xAt(7.94), state.rollMetrics.top + 1));
assert.equal(applied.length,count,"velocity lane and read-only must not create notes");
height = 128;
roll.render();
assert.equal(state.rollMetrics.velocityHeight,0);
assert.equal(state.noteHitRegions.length,2);
assert.ok(state.noteHitRegions.every(note => note.height < state.rollMetrics.rollHeight / state.rollMetrics.pitchSpan));
height = 420;
roll.render();
assert.equal(state.view.pitchTop,76,"resizing the viewport back restores its pitch center");
const tap = async (x,y,modifier) => {
  roll.handlePointerDown({...input("pointerdown",x,y), [modifier]:true});
  await roll.handlePointerUp({...input("pointerup",x,y), [modifier]:true});
};
const b = state.noteHitRegions.find(note => note.note_id === "b");
await tap(b.x + 1,b.y + 1,"ctrlKey");
assert.deepEqual(picked,["a"],"Ctrl removes only the target even in read-only mode");
await tap(b.x + 1,b.y + 1,"metaKey");
assert.deepEqual(picked,["a","b"],"Cmd adds a note without replacing the current selection");
manual = true;
await tap(a.x + 1,state.rollMetrics.velocityTop + 1,"ctrlKey");
assert.equal(applied.at(-1)[0],"selection.set","Ctrl-clicking velocity must not write a new value");
roll.runViewAction("fit");
assert.ok(state.rollMetrics.visibleDuration < 12);
assert.ok(state.rollMetrics.visibleStartBeat <= clip.start_beats);
assert.ok(state.rollMetrics.visibleEndBeat >= clip.start_beats + clip.duration_beats);
const { visibleStartBeat,visibleEndBeat,left,rollWidth } = state.rollMetrics;
roll.updatePlayhead(visibleStartBeat + (visibleEndBeat-visibleStartBeat)/2);
assert.equal(playhead.style.transform,`translateX(${Math.round(left+rollWidth/2)}px)`);
roll.updatePlayhead(visibleEndBeat+1);
assert.equal(playhead.hidden,true);
console.log("PASS: remembered note length, snapped/free gestures, group bounds, short-layout geometry, note/velocity routing and edit-mode guard");
