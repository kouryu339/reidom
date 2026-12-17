import assert from "node:assert/strict";
import { transportIntent } from "../apps/studio-web/src/features/audio/transport-intent.js";
import { resolveEditorShortcut } from "../apps/studio-web/src/features/workspace/editor-shortcuts.js";
import { drumStepPage, drumStepCommand } from "../apps/studio-web/src/features/piano-roll/drum-steps.js";
import { updateTrackFades } from "../apps/studio-web/src/features/arrangement/track-fades.js";
import { recentEdits } from "../apps/studio-web/src/features/workspace/editor-reference.js";

const project = { tracks:[{track_id:"a"},{track_id:"b"}], transport:{playing:false,recording:false} };
assert.throws(()=>transportIntent("recording",project),/录制轨道/);
assert.deepEqual(transportIntent("recording",project,"a"),
  ["transport.set_state",{recording:true,playing:true,record_track_id:"a"}]);
const recording = {...project,transport:{playing:true,recording:true,record_track_id:"a"}};
assert.deepEqual(transportIntent("recording",recording,"b"),["transport.set_state",{recording:true,playing:true,record_track_id:"b"}]);
assert.deepEqual(transportIntent("recording",recording,"a"),["transport.set_state",{recording:false,playing:false}]);
assert.deepEqual(transportIntent("rewind",recording),
  ["transport.set_state",{position:"001.1.1",playing:false,recording:false}]);
assert.deepEqual(transportIntent("panic",recording),["transport.panic",{}]);
assert.deepEqual(resolveEditorShortcut({key:" ",code:"Space",shiftKey:true},"steps",false),{action:"panic"});
assert.equal(resolveEditorShortcut({key:"Delete"},"steps",true),null);
assert.equal(resolveEditorShortcut({key:"F1"},"steps",false).action,"help");

const clip = {clip_id:"beats",start_beats:8.125,duration_beats:4.01,notes:[
  {note_id:"kick",pitch:36,start_beats:8.125,velocity:100},
  {note_id:"swing",pitch:42,start_beats:8.41,velocity:62},
  {note_id:"other",pitch:61,start_beats:8.375,velocity:75},
]};
const quarter = drumStepPage(clip,3.5,0);
const soloSnare = drumStepPage(clip,3.5,0,null,"starter.snare");
assert.deepEqual(soloSnare.rows.map(row=>row.pitch),[38]);
assert.equal(quarter.rows[0].cells.length,14);
assert.deepEqual(drumStepCommand(clip,quarter.rows[0],quarter.rows[0].cells[0]),["notes.delete",{note_ids:["kick"]}]);
assert.deepEqual(drumStepCommand(clip,quarter.rows[2],quarter.rows[2].cells[1]),["notes.add",{
  clip_id:"beats",pitch:42,velocity:76,channel:10,start_beats:8.375,duration_beats:0.25,
}]);
assert.equal(quarter.rows.flatMap(row=>row.cells.flatMap(cell=>cell.ids)).includes("swing"),false);
const last = drumStepPage(clip,4,1);
assert.equal(last.rows[0].cells.length,1);
assert.equal(drumStepCommand(clip,last.rows[0],last.rows[0].cells[0]),null);

const first = {start_beats:4,end_beats:5};
const added = updateTrackFades([],first,"in");
assert.deepEqual(added,[{...first,direction:"in"}]);
assert.deepEqual(updateTrackFades(added,first,"out"),[{...first,direction:"out"}]);
assert.deepEqual(updateTrackFades(added,first,null),[]);
assert.throws(()=>updateTrackFades(added,{start_beats:4.5,end_beats:6},"out"),/重叠/);
assert.throws(()=>updateTrackFades(added,{start_beats:4,end_beats:4},"out"),/有效/);

const log = {project_id:"p",entries:[
  {type:"transport.set_state",base_revision:2,result_revision:2,source:"user"},
  {type:"notes.add",base_revision:2,result_revision:3,source:"user"},
  {type:"history.undo",base_revision:3,result_revision:4,source:"user"},
]};
assert.deepEqual(recentEdits(log,"p").map(entry=>entry.title),["撤销","写入音符"]);
assert.deepEqual(recentEdits(log,"elsewhere"),[]);
console.log("PASS: transport and emergency stop, step editor and off-grid preservation, fade ranges, scoped shortcuts and edit history");
