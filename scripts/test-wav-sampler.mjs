import assert from "node:assert/strict";
import { maxSampleBytes, readSampleFile, sampleRootLabel, validateSampleFile } from "../apps/studio-web/src/features/audio/sample-picker.js";
import { findInstruments, instrumentLabel } from "../apps/studio-web/src/features/audio/instrument-catalog.js";
import { drumStepPage } from "../apps/studio-web/src/features/piano-roll/drum-steps.js";
import { createTimelineMap } from "../apps/studio-web/src/shared/musical-time.js";

function makeWav(rate, frames) {
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ",8); wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(rate,24); wav.writeUInt32LE(rate*2,28);
  wav.writeUInt16LE(2,32); wav.writeUInt16LE(16,34);
  wav.write("data",36); wav.writeUInt32LE(frames*2,40);
  for (let i=0; i<frames; ++i) wav.writeInt16LE(4096,44+i*2);
  return wav;
}
const wav = makeWav(22050,4410);
const source = await readSampleFile(new File([wav],"短音.WAV"),60);
assert.deepEqual(Buffer.from(source.wav_base64,"base64"),wav);
assert.equal(source.root_pitch,60);
assert.equal(source.name,"短音.WAV");
assert.equal(sampleRootLabel(60),"C4");
assert.equal(sampleRootLabel(69),"A4");
assert.equal(instrumentLabel("sampler"),"WAV 采样");
assert.ok(!findInstruments().some(sound=>sound.id==="sampler"),"sampler cannot be selected without a file");
assert.throws(()=>validateSampleFile({name:"big.wav",size:maxSampleBytes+1}),/512 KiB/);
await assert.rejects(()=>readSampleFile(new File([wav],"wrong.mid"),60),/WAV/);
await assert.rejects(()=>readSampleFile(new File([wav],"ok.wav"),60.25),/原始音高/);
await assert.rejects(()=>readSampleFile(new File(["not a wav"],"broken.wav"),60),/RIFF WAV/);
const clock = createTimelineMap([{start_beats:0,bpm:120}],[
  {start_beats:0,numerator:4,denominator:4},{start_beats:8,numerator:6,denominator:8},
]);
const drumPhrase = {start_beats:7,duration_beats:5,notes:[]};
assert.equal(drumStepPage(drumPhrase,4,0,clock).rows[0].cells.length,4);
assert.equal(drumStepPage(drumPhrase,4,1,clock).rows[0].cells.length,12);
assert.equal(drumStepPage(drumPhrase,4,2,clock).rows[0].cells[0].beat,11);
console.log("PASS: WAV payload, file and pitch guards, and separate sampler selection");

if (process.argv.includes("--native")) {
  const { spawn } = await import("node:child_process");
  const { mkdtemp, readFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join, resolve } = await import("node:path");
  const { createConnection } = await import("node:net");
  const { randomUUID } = await import("node:crypto");
  const workspace = resolve(import.meta.dirname,"..");
  const directory = await mkdtemp(join(tmpdir(),"reidom-sampler-fixture-"));
  const port = 47149;
  const engine = spawn(join(workspace,"build/engine-ninja/reidom-engine_artefacts/Release/reidom-engine.exe"),["--port",String(port)],{
    env:{...process.env, REIDOM_DOCUMENT_DIR:directory}, windowsHide:true,
  });
  const call = request => new Promise((done, fail) => {
    const socket = createConnection({host:"127.0.0.1",port},()=>socket.end(JSON.stringify(request)+"\n"));
    let text = "";
    socket.setTimeout(10000,()=>socket.destroy(Error("engine timeout")));
    socket.on("data",chunk=>text+=chunk);
    socket.on("error",fail);
    socket.on("end",()=>{try {done(JSON.parse(text));} catch(error){fail(error);}});
  });
  const ok = async request => {
    const response = await call(request);
    assert.equal(response.ok,true,JSON.stringify(response));
    return response.result;
  };
  const state = async () => (await ok({method:"snapshot.get"})).ui_snapshot.project;
  const command = async (type,payload) => {
    const current=await state(), id=randomUUID();
    return {method:"command.apply",command:{schema:"reidom-command/v2",project_id:current.project_id,
      base_revision:current.revision,edit_epoch:current.editing.edit_epoch,
      source:"user",command_id:id,idempotency_key:id,type,payload}};
  };
  const edit = async (type,payload) => ok(await command(type,payload));
  function waveSamples(buffer) {
    for (let at=12;at+8<=buffer.length;) {
      const size=buffer.readUInt32LE(at+4);
      if (buffer.toString("ascii",at,at+4)==="data") return buffer.subarray(at+8,at+8+size);
      at+=8+size+(size%2);
    }
    assert.fail("missing data chunk");
  }
  function audibleFrameCount(bytes,start,end) {
    let count=0;
    for (let i=start;i<end;++i) if (Math.abs(bytes.readInt16LE(i*4))>8) ++count;
    return count;
  }
  let ready = false;
  try {
    await new Promise((done, fail)=>{
      const timer=setTimeout(()=>fail(Error("engine readiness timeout")),10000);
      engine.stdout.on("data",data=>{if(String(data).includes("ready")){clearTimeout(timer);done();}});
      engine.once("exit",code=>{clearTimeout(timer);fail(Error(`engine exited ${code}`));});
      engine.once("error",error=>{clearTimeout(timer);fail(error);});
    });
    ready=true;
    await ok({method:"project.new",name:"采样验证",tempo:120});
    await ok({method:"edit.mode",source:"user",mode:"manual"});
    await edit("tracks.add",{name:"采样",instrument:"sampler",sampler:source,start_beats:0,duration_beats:4});
    let now=await state();
    const trackId=now.tracks[0].track_id, clipId=now.clips[0].clip_id;
    assert.equal(now.tracks[0].sampler.name,"短音.WAV");
    assert.equal(now.tracks[0].sampler.root_pitch,60);
    assert.ok(!Object.hasOwn(now.tracks[0].sampler,"wav_base64"),"normal snapshots must not contain sample bytes");
    await edit("notes.add",{clip_id:clipId,pitch:60,start_beats:0,duration_beats:1});
    await edit("notes.add",{clip_id:clipId,pitch:72,start_beats:2,duration_beats:1});
    const failed = await call(await command("tracks.set_instrument",{track_id:trackId,instrument:"sampler",
      sampler:{...source,wav_base64:"aW52YWxpZA=="}}));
    assert.equal(failed.ok,false);
    assert.equal((await state()).tracks[0].sampler.name,"短音.WAV");
    const saved=await ok({method:"project.export_json"});
    assert.equal(saved.project.format_version,3);
    assert.equal(saved.project.tracks[0].sampler.wav_base64,source.wav_base64);
    await edit("tracks.set_instrument",{track_id:trackId,instrument:"piano"});
    assert.equal((await state()).tracks[0].sampler,undefined);
    await ok({method:"history.undo"});
    assert.equal((await state()).tracks[0].sampler.name,"短音.WAV");
    await ok({method:"project.import_json",source:"restore",project:saved.project});
    now=await state();
    assert.equal(now.tracks[0].sampler.root_pitch,60);
    const output=join(directory,"sample.wav");
    let job=await ok({method:"project.render_wav",output_path:output,sample_rate:22050,bit_depth:16,
      start_beats:0,end_beats:4,tail_seconds:0});
    const deadline=Date.now()+12000;
    while(!job.complete && Date.now()<deadline) {
      await new Promise(resolve=>setTimeout(resolve,25));
      job=await ok({method:"render.status",job_id:job.job_id});
    }
    assert.equal(job.success,true,job.error);
    const pcm=waveSamples(await readFile(output));
    const rootCount=audibleFrameCount(pcm,0,11025);
    const octaveCount=audibleFrameCount(pcm,22050,33075);
    assert.ok(rootCount>4000 && octaveCount>2000, "both sampler notes have audio");
    assert.ok(rootCount/octaveCount>1.9 && rootCount/octaveCount<2.1,"octave playback reads the same WAV at twice the speed");
    await edit("tracks.add",{name:"鼓组",instrument:"drums",start_beats:0,duration_beats:4});
    now=await state();
    const kit=now.tracks.at(-1).track_id, pattern=now.clips.at(-1).clip_id;
    const kick={track_id:kit,pitch:36,sampler:{...source,root_pitch:36}};
    await edit("tracks.set_drum_sample",kick);
    const wrongPad=await call(await command("tracks.set_drum_sample",{...kick,pitch:37}));
    assert.equal(wrongPad.ok,false);
    assert.equal((await state()).tracks.at(-1).drum_samples[0].root_pitch,36);
    assert.ok(!("wav_base64" in (await state()).tracks.at(-1).drum_samples[0]));
    await edit("tracks.set_drum_sample",{track_id:kit,pitch:36,reset:true});
    assert.equal((await state()).tracks.at(-1).drum_samples,undefined);
    await ok({method:"history.undo"});
    await edit("notes.add",{clip_id:pattern,pitch:36,start_beats:1,duration_beats:1});
    const drumFile = (await ok({method:"project.export_json"})).project;
    assert.equal(drumFile.tracks.at(-1).drum_samples[0].wav_base64,source.wav_base64);
    await ok({method:"project.import_json",source:"restore",project:drumFile});
    assert.deepEqual((await state()).tracks.at(-1).drum_samples.map(({root_pitch})=>root_pitch),[36]);
    const drumOutput=join(directory,"drum.wav");
    job=await ok({method:"project.render_wav",output_path:drumOutput,sample_rate:22050,bit_depth:16,
      start_beats:1,end_beats:2,tail_seconds:0});
    for (let i=0;!job.complete && i<200;++i) {
      await new Promise(resolve=>setTimeout(resolve,25));
      job=await ok({method:"render.status",job_id:job.job_id});
    }
    assert.equal(job.success,true,job.error);
    assert.ok(audibleFrameCount(waveSamples(await readFile(drumOutput)),0,4400)>4000,
      "the kick-only range must contain the attached sample");
    console.log("PASS: native sample validation, immutable snapshots, undo/reopen, and pitched WAV readback");
  } finally {
    if (ready) await call({method:"engine.shutdown"}).catch(()=>{});
    engine.kill();
  }
}
