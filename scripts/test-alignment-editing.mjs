import assert from "node:assert/strict";
import {builtinInstrumentId, findInstruments, instrumentLabel, trackInstrumentId} from "../apps/studio-web/src/features/audio/instrument-catalog.js";
import {keyOptions, scalePitchClasses, referenceNotes} from "../apps/studio-web/src/features/piano-roll/pitch-guides.js";
import {createNoteClipboard, copyNotePhrase, pasteNotePhrase} from "../apps/studio-web/src/features/piano-roll/note-clipboard.js";
import {copyClipGroup, createClipClipboard, placeClipGroup} from "../apps/studio-web/src/features/arrangement/clip-clipboard.js";
import {resolveEditorShortcut} from "../apps/studio-web/src/features/workspace/editor-shortcuts.js";
import {resolveEditCommand} from "../apps/studio-web/src/features/workspace/edit-actions.js";

assert.equal(findInstruments("").length, 30);
assert.equal(findInstruments("wurlitzer", "piano")[0].id, "starter.wurlitzer");
assert.equal(findInstruments("钢弦", "guitar")[0].id, "starter.steel_guitar");
assert.equal(findInstruments("电子 鼓")[0].id, "drums");
assert.equal(findInstruments("synth-lead")[0].id, "lead");
assert.equal(findInstruments("不存在").length, 0);
assert.equal(instrumentLabel("warm-pad"), "氛围合成器");
assert.equal(builtinInstrumentId("nope"), null);
assert.equal(trackInstrumentId({instrument_ref:"warm-pad",instrument:"bass"}), "warm-pad");
assert.equal(new Set(keyOptions.map(({value})=>value)).size, 24);
assert.deepEqual([...scalePitchClasses("C major")],[0,2,4,5,7,9,11]);
assert.deepEqual([...scalePitchClasses("A minor")],[9,11,0,2,4,5,7]);
assert.equal(scalePitchClasses("unknown"), null);

const clip={clip_id:"lead",track_id:"lead",start_beats:8,duration_beats:4,notes:[
  {note_id:"a",pitch:60,start_beats:8,duration_beats:1,velocity:74,channel:2},
  {note_id:"b",pitch:62,start_beats:9,duration_beats:0.5,velocity:98,channel:2},
]};
const backing={clip_id:"bass",track_id:"bass",start_beats:7,duration_beats:3,notes:[
  {pitch:40,start_beats:7,duration_beats:6},{pitch:45,start_beats:11,duration_beats:1},
]};
const project={clips:[clip,backing],tracks:[{track_id:"lead",name:"旋律"},{track_id:"bass",name:"贝斯"}]};
assert.deepEqual(referenceNotes(project.clips, project.tracks, "lead", 8, 12), {notes:[{pitch:40,start:8,end:10}],sources:["贝斯"]});
assert.equal(backing.notes[0].duration_beats,6);
const phrase=copyNotePhrase(clip.notes,["a","b"]);
assert.equal(phrase[1].offset_beats,1);
assert.equal(pasteNotePhrase(phrase,clip,10).notes[1].start_beats,11);
assert.equal(pasteNotePhrase(phrase,clip,0).notes[0].start_beats,8);
assert.equal(pasteNotePhrase(phrase,clip,10).notes[0].channel,2);
assert.throws(()=>pasteNotePhrase(phrase,clip,11), /空间不足/);

let allow=false, deleted=false, selection=["a","b"], calls=[];
const controller=createNoteClipboard({getProject:()=>project,getClipId:()=>"lead",selectedIds:()=>selection,
  getCursorBeat:()=>9,manual:()=>allow,report:message=>calls.push(message),
  execute:async(type,payload)=>{calls.push({type,payload:payload()});return type!=="notes.delete"||deleted;}});
await controller("cut"); assert.deepEqual(calls,[]);
allow=true; await controller("cut");
await controller("paste");
assert.ok(calls[1].includes("先复制"));
deleted=true; await controller("cut");
await controller("paste");
assert.equal(calls.at(-1).type,"notes.paste");
assert.equal(calls.at(-1).payload.notes.length,2);
assert.equal(controller.hasContent(),true);

const track = track_id => ({track_id});
const arrangement = {
  revision: 3, tracks: ["lead", "empty", "bass", "keys", "gap", "pad"].map(track),
  clips: [{...clip,name:"Lead"}, {...backing,name:"Bass",start_beats:12,notes:[]}],
};
const group = copyClipGroup(arrangement, ["lead", "bass"]);
const placed = placeClipGroup(group, arrangement.tracks, "keys", 24);
assert.deepEqual(placed.map(c => [c.track_id, c.start_beats, c.duration_beats]), [["keys",24,4],["pad",28,3]]);
assert.deepEqual(placed[0].notes[1],{pitch:62,velocity:98,channel:2,start_beats:25,duration_beats:0.5});
assert.equal("note_id" in placed[0].notes[0],false);
assert.equal(copyClipGroup(arrangement, ["lead","missing"]),null);
assert.throws(()=>placeClipGroup(group, arrangement.tracks, "pad", 24),/没有足够/);
const hidden = copyClipGroup({...arrangement,clips:[{...clip,notes:[{...clip.notes[0],start_beats:7}]}]},["lead"]);
assert.throws(()=>placeClipGroup(hidden,arrangement.tracks,"keys",0),/裁切前/);

let working = arrangement, clipManual = true, rejectCut = true, queued;
const clipCommands = [], feedback = [];
const clipClipboard = createClipClipboard({
  getProject:()=>working, getTarget:()=>({trackId:"keys",beat:24}),
  getSelection:()=>["lead","bass"], manual:()=>clipManual,
  notify:message=>feedback.push(message), report:message=>feedback.push(message),
  execute:async(type,payload)=>{
    if (type === "clips.delete" && queued) await queued;
    try { clipCommands.push([type,payload()]); }
    catch (error) {feedback.push(error.message);return false;}
    return type !== "clips.delete" || !rejectCut;
  },
});
clipManual=false; await clipClipboard.run("cut"); assert.equal(clipClipboard.hasContent(),false);
clipManual=true; await clipClipboard.run("cut"); assert.equal(clipClipboard.hasContent(),false);
const transfer = new Map();
await clipClipboard.run("copy",{transfer:{setData:(key,value)=>transfer.set(key,value)}});
assert.equal(clipClipboard.hasContent(),true);
const midiText = transfer.get("text/plain");
assert.match(midiText,/^Reidom MIDI v1 .*\n0\t1\t60\t74\t2\n1\t0.5\t62\t98\t2$/);
assert.ok(clipClipboard.matches({getData:key=>transfer.get(key).replaceAll("\n","\r\n")}));
assert.ok(!clipClipboard.matches({getData:key=>key==="text/plain" ? midiText : ""}));
assert.ok(!clipClipboard.matches({getData:()=>"other text"}));
const beforeCut = feedback.at(-1);
rejectCut=false;
let release;
queued = new Promise(resolve => {release=resolve;});
const cut = clipClipboard.run("cut",{clipIds:["lead"]});
working = {...arrangement, revision:4};
await clipClipboard.run("copy",{clipIds:["bass"]}); // ignored while cut is pending
assert.equal(feedback.at(-1),beforeCut);
release(); await cut;
assert.match(feedback.at(-1),/工程已变化/);
await clipClipboard.run("paste");
assert.deepEqual(clipCommands.at(-1),["clips.paste",{clips:placed}]);
clipManual=false;
await clipClipboard.run("copy",{clipIds:["lead"],transfer:{setData:(key,value)=>transfer.set(key,value)}});
assert.equal(transfer.get("text/plain"),midiText);
assert.ok(clipClipboard.matches({getData:key=>transfer.get(key)}));

const shortcut = (key, surface, flags = {}, manual = true) => resolveEditorShortcut({key,...flags},surface,manual);
assert.deepEqual(shortcut("v","arrangement",{ctrlKey:true}),{action:"clipboard",surface:"arrangement",value:"paste"});
assert.deepEqual(shortcut("v","notes",{metaKey:true}),{action:"clipboard",surface:"notes",value:"paste"});
assert.equal(shortcut("Delete","arrangement",{},false),null);
assert.equal(shortcut("ArrowUp","arrangement"),null);
assert.equal(shortcut("s","notes"),null);
assert.equal(shortcut("q","arrangement"),null);
assert.equal(shortcut("ArrowUp","notes",{shiftKey:true}).value,"transpose-up");
assert.equal(shortcut("z","notes",{ctrlKey:true,shiftKey:true}).action,"redo");
assert.deepEqual(resolveEditCommand("duplicate",{noteIds:[],clipIds:["lead","bass"],clips:arrangement.clips}),["clips.duplicate",{clip_ids:["lead","bass"],delta_beats:7}]);
assert.deepEqual(resolveEditCommand("delete",{noteIds:["n"],clipIds:["lead"]}),["notes.delete",{note_ids:["n"]}]);
assert.equal(resolveEditCommand("delete",{noteIds:[],clipIds:[]}),null);
console.log("PASS: sound catalog, pitch references, note and clip clipboard, stale cuts, lane mapping, scoped shortcuts and command targets");
