import assert from "node:assert/strict";
import { wavExportOptions } from "../apps/studio-web/src/features/audio/wav-export.js";
import { gainAtBeat, normalizeGainPoints } from "../apps/studio-web/src/features/effects/track-gain-automation.js";
import { searchWorkspaceCommands, workspaceCommands } from "../apps/studio-web/src/features/workspace/command-palette.js";

const params = { mode:"stems", scope:"loop", rate:"48000", depth:"24", tail:"2" };
const project = { project_id:"p", revision:7, transport:{loop_start_beats:4,loop_end_beats:12} };
assert.deepEqual(wavExportOptions(project, params), {
  expected_project_id:"p", expected_revision:7, export_mode:"stems", sample_rate:48000,
  bit_depth:24, tail_seconds:2, start_beats:4, end_beats:12,
});
assert.ok(!Object.hasOwn(wavExportOptions({ ...project, transport:{} }, params), "start_beats"));
assert.equal(wavExportOptions(project, { ...params, mode:"mix", scope:"all" }).export_mode, "mix");
assert.deepEqual(searchWorkspaceCommands(workspaceCommands({hasProject:true,hasClips:true}),"分轨").map(c=>c.id),["stems-export"]);
const points = normalizeGainPoints([{beat:8,gain:.6},{beat:4,gain:0}]);
assert.deepEqual(points, [{beat:4,gain:0},{beat:8,gain:.6}]);
assert.deepEqual([0,2,4,6,8,12].map(beat=>gainAtBeat(points,beat)), [1,.5,0,.3,.6,.6]);
assert.equal(gainAtBeat([],12),1);
assert.equal(gainAtBeat([{beat:0,gain:0}],0),0);
assert.throws(()=>normalizeGainPoints([{beat:1,gain:1},{beat:1,gain:0}]),/同一拍/);
assert.throws(()=>normalizeGainPoints([{beat:NaN,gain:.8}]),/起点/);
assert.throws(()=>normalizeGainPoints([{beat:1,gain:1.6}]),/音量/);
assert.throws(()=>normalizeGainPoints(Array.from({length:257},(_,beat)=>({beat,gain:1}))),/256/);
console.log("PASS: WAV mode and project identity, export command discovery, volume point validation and interpolation");

if (process.argv.includes("--native")) {
  const { spawn } = await import("node:child_process");
  const { mkdtemp, readFile, readdir, writeFile, mkdir } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join, resolve } = await import("node:path");
  const { createConnection } = await import("node:net");
  const { randomUUID } = await import("node:crypto");
  const workspace = resolve(import.meta.dirname,"..");
  const directory = await mkdtemp(join(tmpdir(),"reidom-render-fixture-"));
  const output = join(directory,"导出");
  await mkdir(output);
  await writeFile(join(output,"existing.txt"),"keep");
  const port = 47143;
  const engine = spawn(join(workspace,"build/engine-ninja/reidom-engine_artefacts/Release/reidom-engine.exe"),["--port",String(port)],{
    env:{...process.env, REIDOM_DOCUMENT_DIR:directory}, windowsHide:true,
  });
  const call = request => new Promise((done, fail) => {
    const socket = createConnection({host:"127.0.0.1",port},()=>socket.end(JSON.stringify(request)+"\n"));
    let text = "";
    socket.setTimeout(10000,()=>socket.destroy(Error("engine timeout")));
    socket.on("data",chunk=>text+=chunk);
    socket.on("error",fail);
    socket.on("end",()=>{ try { done(JSON.parse(text)); } catch(error) { fail(error); } });
  });
  const ok = async request => {
    const result = await call(request);
    assert.equal(result.ok,true,JSON.stringify(result));
    return result.result;
  };
  const snapshot = async () => (await ok({method:"snapshot.get"})).ui_snapshot.project;
  const command = async (type,payload) => {
    const current = await snapshot(), id = randomUUID();
    return {method:"command.apply",command:{
      schema:"reidom-command/v2",project_id:current.project_id,base_revision:current.revision,edit_epoch:current.editing.edit_epoch,
      source:"user",type,payload,command_id:id,idempotency_key:id,
    }};
  };
  const apply = async (type,payload) => ok(await command(type,payload));
  const startExport = options => ok({ method:"project.render_wav", export_mode:"stems", output_directory:output,
    start_beats:0, end_beats:4, sample_rate:22050, bit_depth:16, tail_seconds:0, ...options });
  const complete = async job => {
    const end = Date.now()+12000;
    while (!job.complete && Date.now()<end) {
      await new Promise(resolve=>setTimeout(resolve,25));
      job = await ok({ method:"render.status",job_id:job.job_id });
    }
    assert.equal(job.complete,true,"render did not finish");
    return job;
  };
  function pcmData(buffer) {
    assert.equal(buffer.toString("ascii",0,4),"RIFF");
    for (let offset=12;offset+8<=buffer.length;) {
      const size=buffer.readUInt32LE(offset+4);
      if (buffer.toString("ascii",offset,offset+4)==="data") return buffer.subarray(offset+8,offset+8+size);
      offset += 8+size+(size%2);
    }
    assert.fail("missing WAV data chunk");
  }
  let ready = false;
  try {
    await new Promise((done,fail)=>{
      const timer = setTimeout(()=>fail(Error("engine readiness timeout")),10000);
      engine.stdout.on("data",data=>{if(String(data).includes("ready")){clearTimeout(timer);done();}});
      engine.once("exit",code=>{clearTimeout(timer);fail(Error(`engine exited ${code}`));});
      engine.once("error",error=>{clearTimeout(timer);fail(error);});
    });
    ready = true;
    await ok({method:"project.new",name:"分轨测试",tempo:120});
    await ok({method:"edit.mode",source:"user",mode:"manual"});
    for (const [name,start] of [["乐段",0],["乐段",2],["Muted",0]]) {
      await apply("tracks.add",{name,start_beats:0,duration_beats:4});
      const clip = (await snapshot()).clips.at(-1);
      await apply("notes.add",{clip_id:clip.clip_id,pitch:64,start_beats:start,duration_beats:1});
    }
    const ids = (await snapshot()).tracks.map(track=>track.track_id);
    await apply("routes.set_state",{track_id:ids[2],state:{mute:true}});
    const curve = [{beat:0,gain:0},{beat:.5,gain:0},{beat:.75,gain:1}];
    await apply("routes.set_state",{track_id:ids[0],state:{gain_points:curve}});
    const before = await snapshot();
    assert.deepEqual(before.tracks[0].gain_points,curve);
    assert.equal((await call(await command("routes.set_state",{track_id:ids[0],state:{volume:.1,gain_points:[{beat:0,gain:2}]}}))).ok,false);
    assert.deepEqual((await snapshot()).tracks[0], before.tracks[0], "invalid update must not partially change the fader");
    await ok({method:"history.undo"});
    assert.deepEqual((await snapshot()).tracks[0].gain_points,[]);
    await ok({method:"history.redo"});
    assert.deepEqual((await snapshot()).tracks[0].gain_points,curve);
    const saved = await ok({method:"project.export_json"});
    await ok({method:"project.import_json",source:"restore",project:saved.project});
    assert.deepEqual((await snapshot()).tracks[0].gain_points,curve);
    const exported = await complete(await startExport({}));
    assert.equal(exported.success,true,exported.error);
    assert.equal(exported.file_count,2);
    assert.equal(exported.file_path,"");
    const stems = (await readdir(exported.directory_path)).sort();
    assert.deepEqual(stems,["01 - 乐段.wav","02 - 乐段.wav"]);
    const [first, second] = await Promise.all(stems.map(async name=>pcmData(await readFile(join(exported.directory_path,name)))));
    assert.equal(first.length, 2*22050*4);
    assert.equal(first.length,second.length);
    assert.ok(first.subarray(0,4408).every(byte=>byte===0),"automation silences the first half-beat");
    assert.ok(first.subarray(22500,44000).some(byte=>byte!==0));
    assert.ok(second.subarray(0,22050*4).every(byte=>byte===0),"late stem retains its aligned leading silence");
    assert.ok(second.subarray(22050*4).some(byte=>byte!==0));
    const long = await startExport({end_beats:2048,sample_rate:96000});
    await ok({method:"render.cancel",job_id:long.job_id});
    const cancelled = await complete(long);
    assert.equal(cancelled.cancelled,true);
    assert.deepEqual((await readdir(output)).sort(),["existing.txt",exported.directory_path.split(/[\\/]/).at(-1)].sort());
    assert.equal(await readFile(join(output,"existing.txt"),"utf8"),"keep");
    console.log("PASS: native automation rollback, undo/redo and re-open; aligned stems, mute, cancellation and no partial result");
  } finally {
    if (ready) await call({method:"engine.shutdown"}).catch(()=>{});
    engine.kill();
  }
}
