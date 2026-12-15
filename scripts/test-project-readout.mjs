import assert from "node:assert/strict";
import { describeSelection, musicalLocation, transportFacts } from "../apps/studio-web/src/features/workspace/project-readout.js";
import { projectTimeline } from "../apps/studio-web/src/shared/musical-time.js";
import { setLocale } from "../apps/studio-web/src/shared/i18n.js";

globalThis.document = {documentElement:{}};
setLocale("zh-CN");

const clip = { clip_id:"intro", track_id:"guitar", name:"前奏", start_beats:6, duration_beats:4,
  notes:[{note_id:"a",pitch:69,start_beats:8.125,duration_beats:.125,velocity:86},
    {note_id:"b",pitch:60,start_beats:9,duration_beats:.25,velocity:100}] };
const project = { project_id:"song", name:"歌曲",
  tempo_map:[{start_beats:0,bpm:123.5},{start_beats:8,bpm:90}],
  time_signatures:[{start_beats:0,numerator:4,denominator:4},{start_beats:8,numerator:6,denominator:8}],
  tracks:[{track_id:"guitar",name:"主音",instrument_ref:"starter.guitar"},{track_id:"piano",name:"钢琴",instrument_ref:"piano"}],
  clips:[clip], sections:[{id:"s"}],
};
const ref = {clipIds:[],trackIds:[]};
assert.deepEqual(transportFacts(project,7),{tempo:"123.5",meter:"4/4"});
assert.deepEqual(transportFacts(project,8),{tempo:"90",meter:"6/8"});
assert.deepEqual(transportFacts({project_id:"empty"},0),{tempo:"—",meter:"—"});
assert.equal(musicalLocation(projectTimeline(project),8.03),"3.1 + 0.06 拍");
const overview=describeSelection(project,{},ref,null);
assert.equal(overview.title,"歌曲");
assert.deepEqual(overview.fields.map(item=>item.value),["2","1","1"]);
const source=describeSelection(project,{selected_track_ids:["piano"]},{trackIds:["guitar"],clipIds:[]},null);
assert.equal(source.title,"主音");
assert.equal(source.fields[0].value,"尼龙吉他");
const detail=describeSelection(project,{}, {trackIds:[],clipIds:["intro"]},null);
assert.equal(detail.subtitle,"主音 · 尼龙吉他");
assert.deepEqual(detail.fields.map(item=>item.value),["2.3.1","3.5.1","4 四分拍"]);
const note=describeSelection(project,{selected_note_ids:["a"]},ref,clip);
assert.equal(note.title,"A4");
assert.deepEqual(note.fields.map(item=>item.value),["3.1.2","3.1.3","0.125 四分拍","86"]);
const group=describeSelection(project,{selected_note_ids:["b","a"]},ref,clip);
assert.equal(group.fields[2].label,"跨度");
assert.equal(group.fields[2].value,"1.125 四分拍");
const range=describeSelection(project,{selected_track_ids:["guitar"],range:{start_beats:7,end_beats:9}},ref,null);
assert.equal(range.kind,"时间选区");
assert.deepEqual(range.fields.map(item=>item.value),["2.4.1","3.3.1","2 四分拍"]);
const extra = { ...clip, clip_id:"outro", start_beats:12, duration_beats:1 };
const pair = describeSelection({...project,clips:[clip,extra]}, {}, {trackIds:[],clipIds:["intro","outro"]}, null);
assert.equal(pair.title,"2 个片段");
assert.deepEqual(pair.fields.map(item=>item.value),["2.3.1","4.5.1","7 四分拍"]);
setLocale("en");
const english=describeSelection(project,{}, {trackIds:[],clipIds:["intro"]},null);
assert.equal(english.title,clip.name);
assert.deepEqual(english.fields.map(item=>item.label),["Start","End","Duration"]);
console.log("PASS: exact song and selection facts across tempo, meter and language changes");
