import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createConnection } from "node:net";
import { soundFontPresets } from "../apps/studio-web/src/features/audio/soundfont-picker.js";
import { clipToPluginNotes } from "../apps/studio-web/src/features/audio/vst3-render.js";
import orchestra from "../contracts/orchestra-instruments.json" with { type:"json" };
import band from "../contracts/band-instruments.json" with { type:"json" };

const chunk=(name,data)=>{
  const head=Buffer.alloc(8);
  head.write(name); head.writeUInt32LE(data.length,4);
  return Buffer.concat([head,data,...(data.length%2 ? [Buffer.alloc(1)] : [])]);
};
const list=(name,...items)=>chunk("LIST",Buffer.concat([Buffer.from(name),...items]));
const data=(n,entries=[])=>{
  const bytes=Buffer.alloc(n);
  for (const [at,value,size] of entries) bytes.writeUIntLE(value,at,size || 2);
  return bytes;
};
const label=(bytes,at,name)=>{bytes.write(name,at);return bytes;};
const pcm=Buffer.alloc(2200*2);
for (let i=0;i<2200;++i) pcm.writeInt16LE(Math.round(9000*Math.sin(i*.15)),i*2);
const font=chunk("RIFF",Buffer.concat([Buffer.from("sfbk"),list("INFO",chunk("ifil",data(4,[[0,2],[2,1]]))),
  list("sdta",chunk("smpl",pcm)),list("pdta",
    chunk("phdr",label(label(data(76,[[62,1]]),0,"Fixture Voice"),38,"EOP")),
    chunk("pbag",data(8,[[4,1]])),chunk("pgen",data(8,[[0,41]])),
    chunk("inst",label(data(44,[[42,1]]),22,"EOI")),chunk("ibag",data(8,[[4,1]])),
    chunk("igen",data(8,[[0,53]])),
    chunk("shdr",data(92,[[24,2000,4],[28,8,4],[32,1980,4],[36,22050,4],[40,60,1],[44,1]])))]));
const standalone=buffer=>buffer.buffer.slice(buffer.byteOffset,buffer.byteOffset+buffer.byteLength);
assert.deepEqual(soundFontPresets(standalone(font)),[{id:0,name:"Fixture Voice"}]);
assert.throws(()=>soundFontPresets(standalone(font.subarray(0,font.length-1))),/SF2/);
const project={tempo_map:[{start_beats:0,bpm:120},{start_beats:8,bpm:60}]};
const clip={start_beats:7,duration_beats:3,notes:[{start_beats:6,duration_beats:3,pitch:60,velocity:85,channel:2}]};
assert.deepEqual(clipToPluginNotes(project,clip),{seconds:2.5,notes:[{start:0,end:1.5,pitch:60,velocity:85,channel:2}]});
console.log("PASS: SF2 preset table, truncation guard, and variable-tempo MIDI for isolated VST3 export");
if (!process.argv.includes("--native")) process.exit(0);

const path=resolve(import.meta.dirname,"../build/engine-ninja/reidom-engine_artefacts/Release/reidom-engine.exe");
const directory=await mkdtemp(join(tmpdir(),"reidom-font-fixture-")), port=47159;
const requestFile=join(directory,"vst-request.json"), responseFile=join(directory,"vst-response.json");
await writeFile(requestFile,JSON.stringify({operation:"probe",plugin:join(directory,"not-installed.vst3")}));
const worker=spawnSync(path,["--vst3-worker",requestFile,responseFile],{windowsHide:true,timeout:8000});
assert.equal(worker.status,0,worker.stderr?.toString());
assert.equal(JSON.parse(await readFile(responseFile,"utf8")).error.code,"invalid_plugin");
if (process.env.REIDOM_VST3_TEST_BUNDLE) {
  const plugin=resolve(process.env.REIDOM_VST3_TEST_BUNDLE);
  const workerCall=async (operation, fields={})=>{
    const req=join(directory,`worker-${operation}.json`), reply=join(directory,`reply-${operation}.json`);
    await writeFile(req,JSON.stringify({operation,plugin,...fields}));
    const p=spawnSync(path,["--vst3-worker",req,reply],{windowsHide:true,timeout:12000});
    assert.equal(p.status,0,p.stderr?.toString());
    const result=JSON.parse(await readFile(reply,"utf8"));
    assert.equal(result.ok,true,JSON.stringify(result));
    return result.result;
  };
  const probe=await workerCall("probe");
  assert.equal(probe.classes.length,1);
  assert.equal(probe.classes[0].instrument,false);
  const input=join(directory,"input.wav");
  const frames=1024;
  const header=data(44,[[4,36+frames*4,4],[16,16,4],[20,1],[22,2],[24,44100,4],
    [28,176400,4],[32,4],[34,16],[40,frames*4,4]]);
  label(header,0,"RIFF"); label(header,8,"WAVEfmt "); label(header,36,"data");
  const signal=Buffer.alloc(frames*4);
  for (let i=0;i<frames*2;++i) signal.writeInt16LE(8192,i*2);
  await writeFile(input,Buffer.concat([header,signal]));
  const job=await workerCall("effect",{class_id:probe.classes[0].id,input,tail_seconds:0});
  assert.equal(job.frames,frames);
  const result=await readFile(join(directory,"render.wav"));
  const pcm=result.indexOf("data")+8;
  assert.ok(pcm>8);
  assert.ok(Math.abs(result.readIntLE(pcm+60,3)-1048576)<300,"test plug-in must halve input amplitude");
  console.log("PASS: genuine VST3 fixture discovered and rendered in a separate process");
}

const engine=spawn(path,["--port",String(port)],{windowsHide:true,env:{...process.env,REIDOM_DOCUMENT_DIR:directory}});
const request=payload=>new Promise((resolve,reject)=>{
  const socket=createConnection({host:"127.0.0.1",port},()=>socket.end(JSON.stringify(payload)+"\n"));
  let data="";
  socket.setTimeout(10000,()=>socket.destroy(new Error("engine timeout")));
  socket.on("error",reject);
  socket.on("data",chunk=>data+=chunk);
  socket.on("end",()=>{try {resolve(JSON.parse(data));} catch (error) {reject(error);}});
});
const ok=async payload=>{
  const response=await request(payload);
  assert.equal(response.ok,true,JSON.stringify(response));
  return response.result;
};
const snapshot=async()=>(await ok({method:"snapshot.get"})).ui_snapshot.project;
let serial=0;
async function change(type,payload,send=ok) {
  const p=await snapshot(), id=`test-${++serial}`;
  return send({method:"command.apply",command:{schema:"reidom-command/v2",command_id:id,idempotency_key:id,
    project_id:p.project_id,base_revision:p.revision,source:"user",edit_epoch:p.editing.edit_epoch,type,payload}});
}
try {
  await new Promise((done,fail)=>{
    const timer=setTimeout(()=>fail(Error("engine not ready")),10000);
    engine.stdout.on("data",bytes=>{if (String(bytes).includes("ready")) {clearTimeout(timer);done();}});
    engine.once("error",fail);
    engine.once("exit",code=>{clearTimeout(timer);fail(Error(`engine exited ${code}`));});
  });
  await ok({method:"edit.mode",mode:"manual",source:"user"});
  const soundfont={name:"Fixture.sf2",preset:0,sf2_base64:font.toString("base64")};
  await change("tracks.add",{name:"SF2",instrument:"soundfont",soundfont,start_beats:0});
  const p=await snapshot(), track=p.tracks.at(-1), region=p.clips.at(-1);
  assert.equal(track.soundfont.preset_name,"Fixture Voice");
  assert.ok(!Object.hasOwn(track.soundfont,"sf2_base64"));
  await change("notes.add",{clip_id:region.clip_id,pitch:60,start_beats:0,duration_beats:1,velocity:80});
  const original=await snapshot(), invalid=await change("tracks.set_instrument",
    {track_id:track.track_id,instrument:"soundfont",soundfont:{preset:1}},request);
  assert.equal(invalid.ok,false);
  assert.equal((await snapshot()).revision,original.revision);
  const saved=(await ok({method:"project.export_json"})).project;
  assert.equal(saved.tracks.at(-1).soundfont.sf2_base64,soundfont.sf2_base64);
  await change("tracks.set_instrument",{track_id:track.track_id,instrument:"piano"});
  await ok({method:"history.undo"});
  assert.equal((await snapshot()).tracks.at(-1).instrument_ref,"soundfont");
  await ok({method:"project.import_json",source:"restore-test",project:saved});
  const output=join(directory,"soundfont.wav");
  let job=await ok({method:"project.render_wav",output_path:output,sample_rate:22050,bit_depth:16,
    start_beats:0,end_beats:1,tail_seconds:0});
  for (let i=0;!job.complete && i<200;++i) {
    await new Promise(r=>setTimeout(r,25));
    job=await ok({method:"render.status",job_id:job.job_id});
  }
  assert.equal(job.success,true,job.error);
  const wave=await readFile(output);
  const from=wave.indexOf("data")+8;
  assert.ok(from>8);
  let energy=0;
  for (let i=from;i<from+4000;i+=2) energy+=Math.abs(wave.readInt16LE(i));
  assert.ok(energy>30000,"SoundFont must render non-silent PCM");
  console.log("PASS: native SF2 attach/undo/reopen and audio PCM, invalid VST3 isolated failure");
  const signatures = new Set();
  const presets = [
    ["starter.piano",[60]], ["starter.guitar",[60]], ["starter.bass",[60]],
    ["starter.drums",[36,38,42,46]],
    ...orchestra.map(patch=>[patch.id,[patch.id.endsWith(".snare") ? 38 :
      patch.id.endsWith(".piccolo") ? 76 : patch.id.endsWith(".timpani") ? 46 : 60],patch.sustain]),
    ...band.map(patch=>[patch.id,[45,60,72]]),
  ];
  for (const [id,pitches,sustain] of presets) {
    await ok({method:"edit.mode",mode:"manual",source:"user"});
    await change("tracks.set_instrument",{track_id:track.track_id,instrument:id});
    const project=(await ok({method:"project.export_json"})).project;
    const owner=project.tracks.at(-1);
    assert.equal(owner.type,"midi");
    assert.ok(!Object.hasOwn(owner,"kind"));
    assert.equal(owner.instrument_ref,id);
    assert.ok(!owner.soundfont && !JSON.stringify(owner).includes("base64"));
    // Isolate each instrument. Check all four drum-step keys, not just the kick.
    project.tracks = [owner];
    project.clips = project.clips.filter(c=>c.track_id === owner.track_id);
    const originalNote=project.clips[0].notes[0];
    const length=sustain ? 10 : 1;
    project.clips[0].duration_beats=Math.max(project.clips[0].duration_beats,pitches.length*length);
    project.clips[0].notes=pitches.map((pitch,i)=>({
      ...originalNote,note_id:originalNote.note_id+"-"+i,pitch,start_beats:i*length,duration_beats:length,
    }));
    await ok({method:"project.import_json",source:"restore-test",project});
    const uiTrack = (await snapshot()).tracks[0];
    assert.equal(uiTrack.instrument_ref,id);
    assert.match(uiTrack.playable_keys,/^[01]{128}$/);
    assert.ok(!Object.hasOwn(owner,"playable_keys"));
    if (id.startsWith("starter.violin")) {
      assert.equal(uiTrack.playable_keys.indexOf("1"),55);
      assert.equal(uiTrack.playable_keys.lastIndexOf("1"),96);
      for (const pitch of [111,123,119]) assert.equal(uiTrack.playable_keys[pitch],"0");
    }
    const file=join(directory,id+".wav");
    let render=await ok({method:"project.render_wav",output_path:file,sample_rate:22050,bit_depth:16,
      start_beats:0,end_beats:pitches.length*length,tail_seconds:0});
    for (let i=0;!render.complete && i<200;++i) {
      await new Promise(r=>setTimeout(r,25));
      render=await ok({method:"render.status",job_id:render.job_id});
    }
    assert.equal(render.success,true,render.error);
    const bytes=await readFile(file), samples=bytes.subarray(bytes.indexOf("data")+8);
    assert.equal(samples.length % pitches.length,0);
    const stride=samples.length/pitches.length;
    for (const [index,pitch] of pitches.entries()) {
      let peak=0;
      for(let i=index*stride;i+1<(index+1)*stride;i+=2)
        peak=Math.max(peak,Math.abs(samples.readInt16LE(i)));
      assert.ok(peak>10,id+" MIDI "+pitch+": silent");
    }
    if (sustain) {
      let tail=0;
      for (let i=Math.floor(samples.length*.72/2)*2;i<samples.length*.9;i+=2)
        tail=Math.max(tail,Math.abs(samples.readInt16LE(i)));
      assert.ok(tail>10,id+": stopped before the sustained note ended");
    }
    signatures.add(samples.toString("base64"));
  }
  assert.equal(signatures.size,presets.length,"instruments must not collapse to the same voice");
  console.log(`PASS: ${presets.length} offline instruments saved by ID, reopened and rendered distinct audible PCM`);
  await ok({method:"edit.mode",mode:"ai",source:"user"});
  const doc=await ok({method:"document.get"});
  const edit = (instrument,request_id) => ({
    method:"document.edit",project_id:doc.project_id,expected_revision:doc.revision,edit_epoch:doc.edit_epoch,
    request_id,changes:[{op:"upsert",target:"tracks",items:[{ id:track.track_id,instrument }]}],
  });
  assert.equal((await request(edit("starter.unknown","bad-starter"))).ok,false);
  await ok(edit("starter.wurlitzer","change-starter"));
  assert.equal((await snapshot()).tracks[0].instrument_ref,"starter.wurlitzer");
  console.log("PASS: ProjectEdit accepts real catalog IDs and rejects invented ones");
} finally {
  await request({method:"engine.shutdown"}).catch(()=>{});
  engine.kill();
}
