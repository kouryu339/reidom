import assert from "node:assert/strict";
import { bindMidiPicker, captureMidiTarget, isMidiTargetCurrent, readMidiSource } from "../apps/studio-web/src/features/project/midi-import.js";
import { searchWorkspaceCommands, workspaceCommands } from "../apps/studio-web/src/features/workspace/command-palette.js";

const messageBytes = Buffer.from("00ff510307a12000ff58040302180800ff06014100e100408360914060817081400000ff2f00", "hex");
const trackSize = Buffer.alloc(4);
trackSize.writeUInt32BE(messageBytes.length);
const midi = Buffer.concat([Buffer.from("4d546864000000060000000101e04d54726b", "hex"), trackSize, messageBytes]);
const file = new File([midi], "phrase.MIDI");
const source = await readMidiSource(file);
assert.deepEqual(Buffer.from(source.data_base64, "base64"), midi);
await assert.rejects(() => readMidiSource(new File([midi], "phrase.wav")), /请选择/);
await assert.rejects(() => readMidiSource(new File([], "empty.mid")), /8 MiB/);
await assert.rejects(() => readMidiSource({ name:"large.mid",size:9*1024*1024,arrayBuffer(){ assert.fail("read before size check"); } }), /8 MiB/);
await assert.rejects(() => readMidiSource({ name:"short.mid",size:3,arrayBuffer:()=>Uint8Array.of(0,1).buffer }), /不完整/);

let project = { project_id:"a", editing:{edit_epoch:1} }, manual = true;
let beat = 12, clicks = 0;
const calls = [], events = {};
const input = { files:[file], value:"test", click:()=>clicks++, addEventListener:(event,cb)=>events[event]=cb };
const pick = bindMidiPicker({
  input, getTarget:()=>manual ? captureMidiTarget(project,beat) : null,
  onAppend:(selected,target)=>calls.push(["append",selected,target]),
  onOpen:(selected,target)=>calls.push(["open",selected,target]),
});
pick("append");
beat = 24;
events.change({target:input});
assert.equal(clicks,1);
assert.deepEqual(calls[0],["append",file,{projectId:"a",epoch:1,start:12}]);
assert.equal(input.value,"");
assert.equal(isMidiTargetCurrent(calls[0][2],project),true);
pick("open");
events.cancel();
events.change({target:input});
assert.equal(calls.length,1);
pick("open");
project = { ...project, editing:{edit_epoch:2} };
events.change({target:input});
assert.equal(calls[1][0],"open");
assert.equal(isMidiTargetCurrent(calls[1][2],project),false);
manual = false;
pick("append");
assert.equal(clicks,3);
const commands = {hasProject:true,hasTracks:true,hasClips:true};
assert.deepEqual(searchWorkspaceCommands(workspaceCommands(commands),"midi").map(c=>c.id),["midi-export"]);
assert.deepEqual(searchWorkspaceCommands(workspaceCommands({...commands,canEdit:true}),"midi").map(c=>c.id),["midi-add","midi-open","midi-export"]);
console.log("PASS: MIDI selection intent, target capture, stale mode guard, byte limits, and command discovery");

if (process.argv.includes("--native")) {
  const { spawn } = await import("node:child_process");
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join, resolve } = await import("node:path");
  const { createConnection } = await import("node:net");
  const { randomUUID } = await import("node:crypto");
  const root = resolve(import.meta.dirname,"..");
  const directory = await mkdtemp(join(tmpdir(),"reidom-midi-workflow-"));
  const port = 47139;
  const engine = spawn(join(root,"build/engine-ninja/reidom-engine_artefacts/Release/reidom-engine.exe"),["--port",String(port)],{
    env:{...process.env,REIDOM_DOCUMENT_DIR:directory},windowsHide:true,
  });
  const call = request => new Promise((done,fail) => {
    const socket = createConnection({host:"127.0.0.1",port},()=>socket.end(JSON.stringify(request)+"\n"));
    let text = "";
    socket.setTimeout(10000,()=>socket.destroy(Error("engine timeout")));
    socket.on("data",chunk=>text+=chunk);
    socket.on("error",fail);
    socket.on("end",()=>{ try {done(JSON.parse(text));} catch(error){fail(error);} });
  });
  const ok = async request => {
    const response = await call(request);
    assert.equal(response.ok,true,JSON.stringify(response));
    return response.result;
  };
  const snapshot = async () => (await ok({method:"snapshot.get"})).ui_snapshot.project;
  const apply = (state,type,payload,editEpoch = state.editing.edit_epoch) => call({method:"command.apply",command:{
    schema:"reidom-command/v2",project_id:state.project_id,base_revision:state.revision,edit_epoch:editEpoch,
    source:"user",type,payload,command_id:randomUUID(),idempotency_key:randomUUID(),
  }});
  try {
    await new Promise((done,fail) => {
      engine.stdout.on("data",data=>{if (String(data).includes("ready")) done();});
      engine.once("error",fail);
      engine.once("exit",code=>fail(Error(`engine exited ${code}`)));
    });
    const drumMidi=Buffer.from(midi);
    await ok({method:"edit.mode",source:"user",mode:"manual"});
    drumMidi[drumMidi.indexOf(0x91)]=0x99;
    drumMidi[drumMidi.indexOf(0x81)]=0x89;
    await ok({method:"project.import_midi",file_name:"鼓组测试",data_base64:drumMidi.toString("base64")});
    const kit=(await snapshot()).tracks[0];
    assert.equal(kit.instrument_ref,"starter.drums");
    for(const key of [36,38,48,42,51,53,49,75]) assert.equal(kit.playable_keys[key],"1");
    await ok({method:"edit.mode",source:"user",mode:"ai"});
    await ok({method:"project.new",name:"Keep my song",tempo:105});
    const payload = {...source,start_beats:12};
    assert.equal((await apply(await snapshot(),"tracks.import_midi",payload)).error.code,"edit_mode_conflict");
    await ok({method:"edit.mode",source:"user",mode:"manual"});
    assert.equal((await apply(await snapshot(),"tracks.add",{name:"Original"})).ok,true);
    const before = await snapshot();
    assert.equal((await apply(before,"tracks.import_midi",payload,before.editing.edit_epoch-1)).error.code,"edit_mode_conflict");
    const invalid = await apply(before,"tracks.import_midi",{...payload,start_beats:100000});
    assert.match(invalid.error.message,/beyond the project timeline/);
    assert.deepEqual(await snapshot(),before);
    const applied = await apply(before,"tracks.import_midi",payload);
    assert.equal(applied.ok,true,JSON.stringify(applied));
    const after = await snapshot();
    assert.equal(after.project_id,before.project_id);
    assert.equal(after.name,before.name);
    assert.deepEqual(after.tempo_map,before.tempo_map);
    assert.deepEqual(after.time_signatures,before.time_signatures);
    assert.deepEqual(after.markers,before.markers);
    assert.deepEqual(after.tracks[0],before.tracks[0]);
    assert.deepEqual(after.clips[0],before.clips[0]);
    assert.equal(after.tracks[1].midi_events[0].start_beats,12);
    assert.equal(after.clips[1].start_beats,12);
    assert.equal(after.clips[1].notes[0].start_beats,13);
    assert.equal(after.clips[1].notes[0].duration_beats,0.5);
    assert.equal(after.clips[1].notes[0].channel,2);
    await ok({method:"history.undo"});
    assert.deepEqual((await snapshot()).clips,before.clips);
    await ok({method:"history.redo"});
    assert.deepEqual((await snapshot()).clips,after.clips);
    await ok({method:"project.import_midi",...source});
    const opened = await snapshot();
    assert.notEqual(opened.project_id,before.project_id);
    assert.equal(opened.tempo_map[0].bpm,120);
    assert.equal(opened.time_signatures[0].numerator,3);
    assert.equal(opened.markers.length,1);
    const song=(await ok({method:"project.export_json"})).project;
    const clip=song.clips[0];
    clip.start_beats=0;
    clip.duration_beats=4;
    clip.name="Piano B";
    clip.notes=[{...clip.notes[0],start_beats:0,duration_beats:3.01,performance:{expression:[[0,.4],[1,1]]}},
      {...clip.notes[0],note_id:"edge-left",pitch:60,start_beats:0,duration_beats:1},
      {...clip.notes[0],note_id:"edge-right",pitch:60,start_beats:1,duration_beats:1}];
    const reopen=async project=>{
      await ok({method:"project.import_json",source:"test",project});
      await ok({method:"edit.mode",source:"user",mode:"manual"});
    };
    await reopen(song);
    const exportMidi=async()=> (await ok({method:"project.export_midi"})).data_base64;
    const originalMidi=await exportMidi();
    const render=async name=>{
      const {readFile}=await import("node:fs/promises");
      const path=join(directory,name+".wav");
      const state=await snapshot();
      let job=await ok({method:"project.render_wav",output_path:path,expected_project_id:state.project_id,
        expected_revision:state.revision,sample_rate:44100,bit_depth:16,start_beats:0,end_beats:4,tail_seconds:0});
      for(let i=0;i<200&&!job.complete;i++){
        await new Promise(resolve=>setTimeout(resolve,30));
        job=await ok({method:"render.status",job_id:job.job_id});
      }
      assert.equal(job.success,true,JSON.stringify(job));
      const bytes=await readFile(path);
      assert.ok(bytes.subarray(512).some(v=>v!==0));
      return bytes;
    };
    const originalWav=await render("before");
    const split=async(id,at)=>apply(await snapshot(),"clips.split",{clip_ids:[id],at_beats:at});
    for(const at of [0,.01,3.99,4]) assert.equal((await split(clip.clip_id,at)).ok,false);
    assert.equal((await split(clip.clip_id,1)).ok,true);
    const first=(await snapshot()).clips;
    assert.equal(first[0].notes[1].note_id,"edge-left");
    assert.equal(first[1].notes[1].note_id,"edge-right");
    assert.equal((await split(first[1].clip_id,3)).ok,true);
    const cut=(await ok({method:"project.export_json"})).project;
    assert.deepEqual(cut.clips.map(c=>c.name),["Piano B","Piano B","Piano B"]);
    assert.ok(Math.abs(cut.clips[2].notes[0].duration_beats-.01)<1e-8);
    assert.equal(await exportMidi(),originalMidi);
    await reopen(cut);
    assert.equal(await exportMidi(),originalMidi);
    assert.ok(originalWav.equals(await render("after")),"WAV changed after split and reload");
    const tail={clip_ids:[cut.clips[2].clip_id]};
    assert.equal((await apply(await snapshot(),"clips.move",{...tail,delta_beats:2})).ok,true);
    assert.notEqual(await exportMidi(),originalMidi);
    await ok({method:"history.undo"});
    assert.equal(await exportMidi(),originalMidi);
    assert.equal((await apply(await snapshot(),"clips.delete",tail)).ok,true);
    assert.notEqual(await exportMidi(),originalMidi);
    await ok({method:"history.undo"});
    assert.equal(await exportMidi(),originalMidi);
    console.log("PASS: split boundaries, IDs, repeated cuts, short tails, MIDI continuity, reload, movement, deletion and undo");
    for (const [instrument, pitches] of Object.entries({
      piano:[60,64], guitar:[52,59], bass:[36,40], drums:[36,38,42,48,49,51,53,75]
    })) {
      const probe=structuredClone(song);
      probe.tracks[0].instrument_ref="starter."+instrument;
      const step=4/pitches.length;
      probe.clips[0].notes=pitches.map((pitch,i)=>({...clip.notes[1],note_id:"hq-"+i,
        pitch,start_beats:i*step,duration_beats:step,velocity:i%2?106:70}));
      await reopen(probe);
      assert.equal((await snapshot()).tracks[0].instrument_ref,"starter."+instrument);
      await render(instrument);
    }
    console.log("PASS: starter piano, guitar, bass and drums render non-silent audio");
    console.log("PASS: native append, rollback, timing and channel preservation, undo/redo, and opening as a new project");
  } finally { await call({method:"engine.shutdown"}).catch(()=>{}); engine.kill(); }
}
