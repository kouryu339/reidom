import assert from "node:assert/strict";
import { buildChordVariation } from "../apps/studio-web/src/features/piano-roll/chord-variation.js";
import { createClipNoteCommit } from "../apps/studio-web/src/features/piano-roll/clip-note-session.js";
import { keyDefinition, keyOptions } from "../apps/studio-web/src/features/piano-roll/pitch-guides.js";

const note = (note_id, start_beats, pitch, duration_beats = 1, velocity = 80) =>
  ({ note_id, start_beats, duration_beats, pitch, velocity, channel:3 });
const clip = { clip_id:"phrase", start_beats:8, duration_beats:4, notes:[
  note("c",8,60), note("g",8,67), note("e",8,64),
  note("melody",9.5,72,0.2),
  note("a",10,57), note("f",10,65), note("a2",10,69), note("unselected",11.5,50,0.2),
] };
const ids = ["c","e","g","melody","a","f","a2"];
const opts = { kind:"arpeggio",direction:"alternate",spacing:0.25,variation:false,seed:0 };
const original = structuredClone(clip);
const broken = buildChordVariation(clip, ids, opts);
assert.equal(broken.groupCount,2);
assert.deepEqual(broken.edits.map(edit => [edit.note_id,edit.start_beats]),[
  ["c",8],["e",8.25],["g",8.5],["a2",10],["f",10.25],["a",10.5],
]);
assert.deepEqual(clip, original, "preview must not mutate the source");
assert.ok(broken.edits.every(edit => edit.duration_beats > 0 && edit.velocity === 80 && !("pitch" in edit) && !("channel" in edit)));
const strummed = buildChordVariation(clip, ids, { ...opts, kind:"strum",spacing:0.0625,direction:"down" });
assert.equal(strummed.edits[0].note_id,"g");
assert.equal(strummed.edits[1].start_beats,8.0625);
assert.equal(strummed.edits[1].duration_beats,0.9375);
assert.ok(strummed.edits[1].duration_beats > broken.edits[1].duration_beats);
const suspended = buildChordVariation(clip,["c","e","g"],{...opts,kind:"suspension",spacing:0.5});
assert.deepEqual(suspended.edits,[{note_id:"e",start_beats:8.5,duration_beats:0.5,velocity:80}]);
assert.deepEqual(suspended.additions,[{pitch:65,start_beats:8,duration_beats:0.5,velocity:80,channel:3}]);
assert.throws(()=>buildChordVariation(clip,["c","g"],{...opts,kind:"suspension",spacing:0.5}),/三和弦/);
const changeKey = {kind:"key-change",sourceKey:"C major",targetKey:"D minor"};
const changed = buildChordVariation(clip,["c","e","g","melody"],changeKey);
assert.deepEqual(changed.edits.map(({note_id,pitch,start_beats,duration_beats})=>[note_id,pitch,start_beats,duration_beats]),[
  ["c",62,8,1], ["e",65,8,1], ["g",69,8,1],
]);
assert.throws(()=>buildChordVariation(clip,["c","e","g"],{...changeKey,sourceKey:"unknown"}),/原调和目标调/);
const chromatic = {...clip,notes:clip.notes.map(n=>n.note_id==="e"?{...n,pitch:63}:n)};
assert.throws(()=>buildChordVariation(chromatic,["c","e","g"],changeKey),/原调之外/);
assert.throws(()=>buildChordVariation(clip,["c","e","g"],{...changeKey,targetKey:"C major"}),/相同/);
for (const {value:sourceKey} of keyOptions) for (const {value:targetKey} of keyOptions) {
  if (sourceKey === targetKey) continue;
  const from = keyDefinition(sourceKey), to = keyDefinition(targetKey);
  const degrees = [0,2,4];
  const scaleClip = {...clip,notes:degrees.map((degree,i)=>note(String(i),8,60+from.tonic+from.degrees[degree]))};
  const result = buildChordVariation(scaleClip,["0","1","2"],{...changeKey,sourceKey,targetKey});
  assert.deepEqual(result.edits.map(edit=>edit.pitch % 12), degrees.map(degree=>(to.tonic+to.degrees[degree])%12));
}

const transitionClip = {...clip,notes:[
  note("a",8,60),note("b",8,64),note("c",8,67),
  note("x",9,62),note("y",9,65),note("z",9,69),
  note("unrelated",10,50),
]};
const transitionIds = ["a","b","c","x","y","z"];
const transitionOptions = {kind:"transition",targetKey:"D minor",spacing:0.25};
const transition = buildChordVariation(transitionClip,transitionIds,transitionOptions);
assert.deepEqual(transition.edits.map(({note_id,duration_beats})=>[note_id,duration_beats]),[["a",0.75],["b",0.75],["c",0.75]]);
assert.deepEqual(transition.additions.map(note=>note.pitch % 12),[9,1,4,7]);
assert.ok(transition.additions.every(note=>note.channel===3 && note.start_beats===8.75 && note.duration_beats===0.25));
assert.throws(()=>buildChordVariation(transitionClip,transitionIds,{...transitionOptions,targetKey:"D major"}),/主三和弦/);
const overlap = {...transitionClip,notes:[...transitionClip.notes,note("collides",8.8,59,0.1)]};
assert.throws(()=>buildChordVariation(overlap,transitionIds,transitionOptions),/未选中/);
const gap = {...transitionClip,notes:transitionClip.notes.map(n=>n.start_beats===8?{...n,duration_beats:0.5}:n)};
assert.throws(()=>buildChordVariation(gap,transitionIds,transitionOptions),/需要连续/);
const human = { ...opts, variation:true,seed:402 };
assert.deepEqual(buildChordVariation(clip, ids, human),buildChordVariation(clip, [...ids].reverse(), human));
assert.notDeepEqual(buildChordVariation(clip,ids,human).edits,buildChordVariation(clip,ids,{ ...human,seed:403 }).edits);

const edge = { ...clip, notes:[note("one",11.8125,60,0.1875,1),note("two",11.8125,64,0.1875,127),note("three",11.8125,67,0.1875)] };
const near = buildChordVariation(edge, ["one","two","three"], human);
assert.ok(near.fitted);
assert.ok(near.edits.every(edit => edit.start_beats + edit.duration_beats <= 12 + 1e-10 && edit.velocity >= 1 && edit.velocity <= 127));
const short = { ...edge, notes:edge.notes.map(item => ({ ...item,duration_beats:0.0625 })) };
assert.throws(()=>buildChordVariation(short,["one","two","three"],opts),/和弦太短/);
assert.throws(()=>buildChordVariation(clip,["c","melody"],opts),/同时发声/);
assert.throws(()=>buildChordVariation(clip,["c","g","gone"],opts),/选区已变化/);
assert.throws(()=>buildChordVariation(clip,["c","g"],{...human,seed:-1}),/有效/);
assert.throws(()=>buildChordVariation(clip,["c","g"],{...opts,kind:"constructor"}),/有效/);

const context = { projectId:"song", epoch:2, revision:3, manual:true, clip };
let current = context;
const commands = [];
const draft = createClipNoteCommit({
  getContext:()=>current,
  execute:(type, payload, options)=>{ commands.push({type,payload,options}); },
});
assert.equal(commands.length,0,"preview/cancel has no write");
draft(broken.edits);
assert.equal(commands.length,1);
assert.equal(commands[0].type,"notes.batch_update");
assert.deepEqual(commands[0].payload(),{clip_id:"phrase",edits:broken.edits});
draft(suspended.edits,suspended.additions);
assert.deepEqual(commands[1].payload(),{clip_id:"phrase",edits:suspended.edits,additions:suspended.additions});
for (const update of [{ manual:false },{ revision:4 },{ epoch:3 },{ projectId:"other" },{ clip:{...clip,clip_id:"other"} }]) {
  current = {...context,...update};
  assert.throws(commands[0].payload,/已变化/);
}
console.log("PASS: chord tools, seeded variation, 552 key pairs, dominant transitions, clip bounds and stale preview guards");
