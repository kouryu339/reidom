import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createConnection, createServer } from "node:net";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { findInstruments, instrumentFamilies } from "../apps/studio-web/src/features/audio/instrument-catalog.js";

const [pack] = JSON.parse(await readFile(new URL("../contracts/sound-packs.json",import.meta.url)));
const catalog = findInstruments();
assert.deepEqual(new Set(catalog.map(item => item.group)),new Set(Object.keys(instrumentFamilies).filter(family=>family!=="custom")));
assert.deepEqual(findInstruments("", "piano").map(item => item.id),["starter.piano","piano","starter.wurlitzer"]);
assert.deepEqual(findInstruments("", "bass").map(item => item.id),["starter.bass","bass"]);
assert.deepEqual(findInstruments("disklavier","piano",[{...pack,installed:true}]).map(item => item.id),[pack.id]);
assert.equal(findInstruments("disklavier","piano",[{...pack,installed:false}]).length,0);
assert.equal(findInstruments("disklavier","drums",[{...pack,installed:true}]).length,0);
console.log("PASS: instrument families, search, and installed pack filtering");
const local = process.argv.includes("--local");
if (!local && !process.env.REIDOM_TEST_SOUND_FONT) process.exit(0);

const fixture = resolve(local ? "engine/assets/starter/band.sf2" : process.env.REIDOM_TEST_SOUND_FONT);
const root = await mkdtemp(join(tmpdir(),"reidom-packs-engine-"));
const location = join(root,"location.json");
const portServer = createServer().listen(0, "127.0.0.1");
await once(portServer,"listening");
const {port} = portServer.address();
await new Promise(done => portServer.close(done));
await writeFile(location, JSON.stringify({directory:local ? join(root,"sounds") : dirname(fixture)}));
if (!local) assert.equal(fixture,resolve(dirname(fixture),pack.id+".sf2"));
const exe = resolve(import.meta.dirname,"../build/engine-ninja/reidom-engine_artefacts/Release/reidom-engine.exe");
const engine = spawn(exe,["--port",String(port),"--parent-pid",String(process.pid)],{windowsHide:true,env:{
  ...process.env, REIDOM_DOCUMENT_DIR:root, REIDOM_LIBRARY_DIR:join(root,"library"), REIDOM_SOUND_PACK_LOCATION:location,
  REIDOM_SOUND_PACK_DIR:root, REIDOM_ENGINE_TOKEN:"", REIDOM_MCP_TOKEN:"",
}});
const reply = payload => new Promise((done,fail) => {
  let body = "";
  const socket = createConnection({host:"127.0.0.1",port},()=>socket.end(JSON.stringify(payload)+"\n"));
  socket.setTimeout(15_000,()=>socket.destroy(Error("test engine timed out")));
  socket.on("error",fail).on("data",chunk=>body+=chunk).on("end",()=>{
    try { done(JSON.parse(body)); } catch(error) { fail(error); }
  });
});
async function rpc(payload) {
  const result = await reply(payload);
  assert.equal(result.ok,true,JSON.stringify(result));
  return result.result;
}
try {
  for (let retries=0;; retries++) {
    try { await rpc({method:"engine.health"}); break; }
    catch (error) { if (retries >= 40) throw error; await delay(250); }
  }
  await rpc({method:"edit.mode",mode:"manual",source:"user"});
  const read = async () => (await rpc({method:"snapshot.get"})).ui_snapshot.project;
  let serial = 0;
  const apply = async (type, payload) => {
    const project = await read();
    const id = "sound-pack-test-" + ++serial;
    await rpc({method:"command.apply",command:{schema:"reidom-command/v2",command_id:id,idempotency_key:id,
      project_id:project.project_id,base_revision:project.revision,edit_epoch:project.editing.edit_epoch,
      source:"user",type,payload}});
  };
  let soundfont = { pack_id:pack.id,preset:pack.preset };
  let second;
  if (local) {
    const imported = await rpc({method:"sources.import",path:fixture});
    assert.match(imported.id,/^local\.[a-f0-9]{64}$/);
    const rows = () => rpc({method:"sources.list"}).then(result=>result.sources);
    const choices = await rows();
    assert.equal(choices.length,3);
    assert.ok(choices.every(choice=>choice.family==="custom" && choice.id===imported.id));
    assert.equal(new Set(findInstruments("","custom",choices).map(row=>row.id)).size,3);
    soundfont = {pack_id:imported.id,preset:choices[1].preset};
    second = {pack_id:imported.id,preset:choices[2].preset};
    assert.equal((await rpc({method:"sources.import",path:fixture})).id,imported.id);
    assert.equal((await rows()).length,3);
    await writeFile(join(root,"source.sf2"),await readFile(fixture));
    const descriptor = join(root,"band.reidom-source.json");
    await writeFile(descriptor,JSON.stringify({schema:"reidom-source/v1",tag:"guitar",file:"source.sf2"}));
    await rpc({method:"sources.import",path:descriptor});
    assert.ok((await rows()).every(choice=>choice.family==="guitar"));
    for (const fields of [{file:"../source.sf2"},{schema:"bad"},{tag:7}]) {
      await writeFile(descriptor,JSON.stringify({schema:"reidom-source/v1",file:"source.sf2",...fields}));
      assert.equal((await reply({method:"sources.import",path:descriptor})).ok,false);
    }
    assert.equal((await reply({method:"agent.download_sound_pack"})).ok,false);
    await rpc({method:"edit.mode",mode:"ai",source:"user"});
    const doc = () => rpc({method:"document.get"});
    const edit = async (items,mode="commit") => {
      const {project_id,revision,edit_epoch} = await doc();
      return {method:"document.edit",project_id,expected_revision:revision,edit_epoch,mode,
        request_id:"bind-"+ ++serial,changes:[{op:"upsert",target:"tracks",items}]};
    };
    const row = {id:"binding",name:"Test",instrument:"soundfont",soundfont};
    const before = await doc();
    await rpc(await edit([row],"validate"));
    for (const bad of [{preset:0},{...soundfont,preset:16511},{...soundfont,pack_id:"../test"},
                       {...soundfont,sf2_base64:"abc"}]) {
      assert.equal((await reply(await edit([row,{...row,id:"bad",soundfont:bad}]))).ok,false);
    }
    assert.deepEqual(await doc(),before);
    await rpc(await edit([row]));
    const binding = async () => (await doc()).song.tracks.find(t=>t.id===row.id).soundfont;
    assert.deepEqual(await binding(),soundfont);
    await rpc(await edit([{id:row.id,soundfont:second}]));
    await rpc(await edit([{id:row.id,volume:0.4}]));
    assert.deepEqual(await binding(),second);
    await rpc(await edit([{id:row.id,instrument:"starter.piano"}]));
    assert.equal(await binding(),undefined);
    await rpc(await edit([row]));
    await rpc({method:"edit.mode",mode:"manual",source:"user"});
    console.log("PASS: document SoundFont validation, atomic rejection, create, rebind, mix and detach");
  }
  await apply("tracks.add",{name:"Pack Piano",instrument:"soundfont",soundfont,create_clip:true,start_beats:0,duration_beats:4});
  await apply("tracks.add",{name:"Second Piano",instrument:"soundfont",soundfont:second || soundfont});
  const live = await read();
  const usage=await rpc({method:"audio.telemetry"});
  for(const key of ["budget_ms","deadline_misses","load_percent","recent_peak_percent"])
    assert(Number.isFinite(usage.callback[key]) && usage.callback[key]>=0,key);
  const sizes=usage.tracks.map(row=>row.bank_bytes);
  assert(usage.unique_bank_bytes>0 && usage.unique_bank_bytes<=sizes.reduce((a,b)=>a+b,0));
  console.log("Audio callback and resident bank bytes",usage.callback,usage.unique_bank_bytes,sizes);
  const track = live.tracks.find(item=>item.name==="Pack Piano");
  if (local) assert.equal(live.tracks.find(item=>item.name==="Second Piano").soundfont.preset, second.preset);
  assert.equal(track.soundfont.pack_missing,false);
  assert.equal(track.soundfont.pack_id,soundfont.pack_id);
  const clip = live.clips.find(item=>item.track_id===track.track_id);
  await apply("notes.add",{clip_id:clip.clip_id,pitch:60,start_beats:0,duration_beats:1,velocity:80});
  const output = join(root,"disklavier.wav");
  let render = await rpc({method:"project.render_wav",output_path:output,sample_rate:22050,bit_depth:16,
    start_beats:0,end_beats:1,tail_seconds:0});
  for (let tries=0;!render.complete && tries<120;tries++) {
    await delay(100);
    render = await rpc({method:"render.status",job_id:render.job_id});
  }
  assert.equal(render.success,true,render.error);
  const wav = await readFile(output);
  const data = wav.indexOf("data") + 8;
  assert.ok(data > 7 && wav.subarray(data).some(value=>value !== 0),"the actual sound pack must render non-silent audio");
  const saved = (await rpc({method:"project.export_json"})).project;
  const savedFont = saved.tracks.find(item=>item.track_id===track.track_id).soundfont;
  assert.equal(savedFont.pack_id,soundfont.pack_id);
  assert.equal(savedFont.preset,soundfont.preset);
  assert.equal(track.type,"midi");
  saved.tracks[0].kind="instrument"; // legacy reader
  assert.ok(!Object.hasOwn(savedFont,"sf2_base64"));
  assert.ok(JSON.stringify(saved).length<100_000,"samples must stay out of project JSON");
  await writeFile(location, JSON.stringify({directory:root}));
  const reopened = await rpc({method:"project.import_json",source:"restore",project:saved});
  assert.equal(reopened.ui_snapshot.project.tracks.find(item=>item.track_id===track.track_id).soundfont.pack_missing,true);
  await writeFile(location, JSON.stringify({directory:local ? join(root,"sounds") : dirname(fixture)}));
  const restored = await rpc({method:"project.import_json",source:"restore",project:saved});
  if (local) assert.deepEqual((await rpc({method:"document.get"})).song.tracks.find(t=>t.id==="binding").soundfont,soundfont);
  assert.equal(restored.ui_snapshot.project.tracks.find(item=>item.track_id===track.track_id).soundfont.pack_missing,false);
  console.log("PASS: real SF2 bank on two tracks, non-silent WAV, compact JSON, missing pack fallback, and directory recovery");
  if (process.argv.includes("--formats"))
    await (await import("./test-sample-formats.mjs")).testFormats({rpc,reply,apply,root,track,clip,read});
} finally {
  engine.kill();
}
