import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, writeFile, access, readdir, mkdir, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, basename } from "node:path";
import { createConnection } from "node:net";
import { randomUUID } from "node:crypto";

const fixture=process.env.REIDOM_VST3_TEST_BUNDLE;
if (!fixture) {
  console.log("SKIP: set REIDOM_VST3_TEST_BUNDLE to the local gain plugin fixture");
  process.exit(0);
}
const binary=resolve(import.meta.dirname,"../build/engine-ninja/reidom-engine_artefacts/Release/reidom-engine.exe");
const plugin=resolve(fixture), root=await mkdtemp(join(tmpdir(),"reidom-vst3-live-test-"));
const input=join(root,"scan.json"), result=join(root,"scan-result.json");
await writeFile(input,JSON.stringify({operation:"probe",plugin}));
const scan=spawnSync(binary,["--vst3-worker",input,result],{windowsHide:true,timeout:15000});
assert.equal(scan.status,0,scan.stderr?.toString());
const description=JSON.parse(await readFile(result,"utf8")).result.classes[0];
const bridge=spawnSync(binary,["--vst3-test",plugin,description.id],{windowsHide:true,timeout:15000});
assert.equal(bridge.status,0,bridge.stderr?.toString() || "live bridge should process PCM and keep delayed dry audio after worker death");

const port=47163, engine=spawn(binary,["--port",String(port)],
  {windowsHide:true,env:{...process.env,REIDOM_DOCUMENT_DIR:root}});
const invoke=req=>new Promise((resolve,reject)=>{
  const socket=createConnection({host:"127.0.0.1",port},()=>socket.end(JSON.stringify(req)+"\n"));
  let data="";
  socket.setTimeout(10000,()=>socket.destroy(Error(`engine timeout: ${req.method}/${req.action || ""}`)));
  socket.on("data",part=>data+=part); socket.on("error",reject);
  socket.on("end",()=>{try { resolve(JSON.parse(data)); } catch(error) { reject(error); }});
});
const ok=async req=>{
  const response=await invoke(req);
  assert.equal(response.ok,true,JSON.stringify(response));
  return response.result;
};
const project=async()=>(await ok({method:"snapshot.get"})).ui_snapshot.project;
async function change(type,payload) {
  const p=await project(), id=randomUUID();
  return ok({method:"command.apply",command:{schema:"reidom-command/v2",command_id:id,idempotency_key:id,project_id:p.project_id,
    base_revision:p.revision,edit_epoch:p.editing.edit_epoch,source:"user",type,payload}});
}
const context = p => ({project_id:p.project_id,revision:p.revision,edit_epoch:p.editing.edit_epoch,
    track_id:p.tracks[0].track_id,slot_id:p.tracks[0].vst3?.id});
async function action(type) {
  return ok({method:"vst3.manage",action:type,...context(await project())});
}
async function render(file, stems=false) {
  let job=await ok({method:"project.render_wav",...(stems?{export_mode:"stems",output_directory:file}:{output_path:file}),
    sample_rate:44100,bit_depth:16,
    start_beats:0,end_beats:2,tail_seconds:0});
  for (let i=0;!job.complete && i<300;++i) {
    await new Promise(resolve=>setTimeout(resolve,25));
    job=await ok({method:"render.status",job_id:job.job_id});
  }
  assert.equal(job.complete,true,JSON.stringify(job));
  return job;
}
function energy(wave) {
  const start=wave.indexOf("data")+8;
  assert.ok(start>8);
  let sum=0;
  for (let i=start;i+2<=wave.length;i+=2) sum+=Math.abs(wave.readInt16LE(i));
  return sum;
}
try {
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error("engine readiness timeout")),10000);
    engine.stdout.on("data",part=>{if (String(part).includes("ready")) {clearTimeout(timer);resolve();}});
    engine.once("error",reject);
    engine.once("exit",status=>{clearTimeout(timer);reject(Error(`engine exited ${status}`));});
  });
  await ok({method:"project.new",name:"VST3 live test",tempo:120});
  await ok({method:"edit.mode",mode:"manual",source:"user"});
  await change("tracks.add",{name:"Dry/Wet",instrument:"lead",start_beats:0,duration_beats:4});
  const p=await project(), clip=p.clips[0];
  await change("notes.add",{clip_id:clip.clip_id,pitch:60,velocity:85,start_beats:0,duration_beats:1});
  const dryFile=join(root,"dry.wav"), wetFile=join(root,"wet.wav");
  assert.equal((await render(dryFile)).success,true);
  const owner=context(await project());
  const rejected=await invoke({method:"vst3.manage",action:"attach",plugin,...owner});
  assert.equal(rejected.ok,false,"a path alone must not authorize native code");
  const grant=randomUUID();
  await writeFile(join(tmpdir(),`reidom-vst-grant-${grant}.json`),
    JSON.stringify({...owner,plugin,class_id:description.id,name:description.name}),{flag:"wx"});
  await ok({method:"vst3.manage",action:"attach",grant,...owner});
  assert.equal((await project()).tracks[0].vst3.active,true);
  assert.ok((await project()).tracks[0].vst3.latency_samples>=512);
  await action("save");
  const wet=await render(wetFile);
  assert.equal(wet.success,true,JSON.stringify(wet));
  const dryWave=await readFile(dryFile), wetWave=await readFile(wetFile);
  assert.equal(wetWave.length,dryWave.length,"pipeline must not add samples to export");
  const ratio=energy(wetWave)/energy(dryWave);
  assert.ok(ratio>.49 && ratio<.52,`wrong VST3 render amplitude ${ratio}`);
  await action("bypass");
  const dryAgain=join(root,"bypassed.wav");
  assert.equal((await render(dryAgain)).success,true);
  const bypassWave=await readFile(dryAgain);
  assert.ok(Math.abs(energy(bypassWave)-energy(dryWave))/energy(dryWave)<.003);
  await ok({method:"history.undo"});
  assert.equal((await project()).tracks[0].vst3.bypass,false);
  const saved=(await ok({method:"project.export_json"})).project;
  assert.equal(saved.tracks[0].vst3.name,description.name);
  assert.ok(saved.tracks[0].vst3.state_base64,"plug-in state must be captured");
  assert.ok(!JSON.stringify(saved).includes("reidom-live-"),"temporary path must not persist");
  assert.ok(!Object.hasOwn(saved.tracks[0].vst3,"plugin"),"binary path must not persist");
  await change("tracks.add",{name:"Dry comparison",instrument:"lead",start_beats:0,duration_beats:4});
  const comparison=(await project()).clips.at(-1);
  await change("notes.add",{clip_id:comparison.clip_id,pitch:60,velocity:85,start_beats:0,duration_beats:1});
  const stems=await render(root,true);
  assert.equal(stems.success,true,JSON.stringify(stems));
  const entries=(await readdir(stems.directory_path)).sort();
  assert.equal(entries.length,2);
  const [effect, plain]=await Promise.all(entries.map(name=>readFile(join(stems.directory_path,name))));
  const e=effect.indexOf("data")+8, d=plain.indexOf("data")+8;
  for (let i=0;i<8000;i+=2)
    assert.ok(Math.abs(effect.readInt16LE(e+i)*2-plain.readInt16LE(d+i))<=3,"VST3 and dry stems are not sample-aligned");
  await ok({method:"project.new",name:"switch"});
  await ok({method:"project.import_json",source:"test",project:saved});
  assert.equal((await project()).tracks[0].vst3.active,false,"opening must not load native code");
  const offline=join(root,"without-plugin.wav"), missing=await render(offline);
  assert.equal(missing.success,false);
  await assert.rejects(access(offline),/ENOENT/);
  const relocatedRoot=join(root,"relocated");
  await mkdir(relocatedRoot);
  const relocated=join(relocatedRoot,basename(plugin));
  await cp(plugin,relocated,{recursive:true});
  const restoredOwner=context(await project()), restoredGrant=randomUUID();
  await writeFile(join(tmpdir(),`reidom-vst-grant-${restoredGrant}.json`),
    JSON.stringify({...restoredOwner,plugin:relocated,class_id:description.id,name:description.name}),{flag:"wx"});
  await ok({method:"vst3.manage",action:"attach",grant:restoredGrant,...restoredOwner});
  assert.equal((await project()).revision,restoredOwner.revision,"reconnecting a moved plug-in is not a document edit");
  const restored=(await ok({method:"project.export_json"})).project;
  assert.deepEqual(restored.tracks[0].vst3,saved.tracks[0].vst3);
  const synthFixture=process.env.REIDOM_VST3_INSTRUMENT_BUNDLE;
  if (synthFixture) {
    const synthPath=resolve(synthFixture);
    await writeFile(input, JSON.stringify({operation:"probe",plugin:synthPath}));
    const synthScan=join(root,"scan-instrument-result.json");
    assert.equal(spawnSync(binary,["--vst3-worker",input,synthScan],{windowsHide:true,timeout:15000}).status,0);
    const synth=JSON.parse(await readFile(synthScan,"utf8")).result.classes.find(item=>item.instrument);
    assert.ok(synth);
    assert.equal(spawnSync(binary,["--vst3-instrument-test",synthPath,synth.id],
      {windowsHide:true,timeout:15000}).status,0,"MIDI gate must sound through the realtime mono-to-stereo bridge and stop");
    const target={...context(await project()),instrument:true};
    const nativeGrant=randomUUID();
    await writeFile(join(tmpdir(),`reidom-vst-grant-${nativeGrant}.json`),
      JSON.stringify({...target,plugin:synthPath,class_id:synth.id,name:synth.name}),{flag:"wx"});
    await ok({method:"vst3.manage",action:"attach",...target,grant:nativeGrant});
    const combined=(await project()).tracks[0];
    assert.ok(combined.vst3.active && combined.vst3_instrument.active,"both independent slots must be live");
    const rendered=join(root,"instrument-through-effect.wav");
    const job=await render(rendered);
    assert.equal(job.success,true,JSON.stringify(job));
    const pcm=await readFile(rendered), start=pcm.indexOf("data")+8;
    assert.ok(start>8);
    const first=pcm.readInt16LE(start), tail=pcm.readInt16LE(start+4*28000);
    assert.ok(first>1100 && first<3600,"the synth fixture output must be audible and processed by the gain effect");
    assert.ok(Math.abs(tail)<=2,"note-off must be applied before the silent tail");
    const file=(await ok({method:"project.export_json"})).project;
    assert.ok(file.tracks[0].vst3_instrument);
    assert.ok(!JSON.stringify(file).includes(synthPath));
    await ok({method:"project.new",name:"No native code on reopen"});
    await ok({method:"project.import_json",source:"test",project:file});
    const savedInstrument=(await project()).tracks[0].vst3_instrument;
    assert.equal(savedInstrument.active,false);
    const failure=await render(join(root,"missing-synth.wav"));
    assert.equal(failure.success,false);
    assert.match(failure.error,/VST3 instrument/i);
    await ok({method:"vst3.manage",action:"bypass",...context(await project()),instrument:true,slot_id:savedInstrument.id});
    assert.equal((await project()).tracks[0].vst3_instrument.bypass,true);
    console.log("PASS: realtime instrument note-on/off, mono/stereo, instrument+effect render, and safe reopen");
  }
  console.log("PASS: realtime VST3 PCM, crash bypass, state and moved-bundle reconnect, mix gain, sample-aligned stems and protected missing-plugin export");
} finally {
  await invoke({method:"engine.shutdown"}).catch(()=>{});
  engine.kill();
}
