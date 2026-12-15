import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createConnection, createServer } from "node:net";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { tmpdir } from "node:os";

const root=await mkdtemp(join(tmpdir(),"reidom-practice-test-"));
const server=createServer().listen(0,"127.0.0.1");
await once(server,"listening");
const {port}=server.address(); await new Promise(r=>server.close(r));
const exe=resolve(import.meta.dirname,"../build/engine-ninja/reidom-engine_artefacts/Release/reidom-engine.exe");
const env={...process.env,REIDOM_DOCUMENT_DIR:root,REIDOM_LIBRARY_DIR:join(root,"library"),
  REIDOM_SOUND_PACK_DIR:process.env.REIDOM_TEST_LIBRARY || root,REIDOM_SOUND_PACK_LOCATION:"",REIDOM_ENGINE_TOKEN:""};
const engine=spawn(exe,["--port",String(port),"--parent-pid",String(process.pid)],{windowsHide:true,env});
const exited=once(engine,"exit");
const reply=(method,data={})=>new Promise((done,fail)=>{
  const s=createConnection({host:"127.0.0.1",port},()=>s.end(JSON.stringify({method,...data})+"\n"));
  let body="";s.setTimeout(12000,()=>s.destroy(Error(method)));s.on("error",fail);
  s.on("data",v=>body+=v);s.on("end",()=>{try{done(JSON.parse(body));}catch(e){fail(e);}});
});
async function rpc(method,data){const r=await reply(method,data);assert.equal(r.ok,true,JSON.stringify(r));return r.result;}
const session=randomUUID();
const command=(name,data)=>rpc("practice."+name,{session,...data});
const peak=async()=>(await rpc("audio.telemetry")).practice_peak;
async function pcm() {
  for (let i=0;i<25;i++) {if (await peak()>.002) return;await wait(28);}
  assert.fail("No live practice PCM");
}
try {
  for (let i=0;i<60;i++) {
    try {await rpc("engine.health");break;} catch(e){if(i===59)throw e;await wait(120);}
  }
  await rpc("project.new",{name:"Practice isolation",tempo:110});
  const project=()=>rpc("project.export_json").then(r=>r.project);
  const baseline=await project();
  await command("begin");
  await command("select",{instrument:"starter.violin"});
  const note={pitch:72,velocity:100,duration:1.15,delay:.025};
  await command("notes",{notes:[{...note,performance:{expression:[[0,0],[1,0]]}}]});
  await wait(180);
  assert.equal(await peak(),0);
  await command("stop");
  await command("notes",{notes:[{...note,performance:{expression:[[0,.65],[1,1]],vibrato:{delay_ms:60}}}]});
  await pcm();
  await command("stop");
  await command("notes",{notes:[note,{...note,pitch:76}]});
  await pcm();
  const font=process.env.REIDOM_TEST_CLARINET;
  if (font) {
    await command("select",{instrument:"soundfont",soundfont:{pack_id:font,preset:0}});
    await command("notes",{notes:[note]});
    await pcm();
  }
  const plugin=process.env.REIDOM_TEST_PRACTICE_VST3;
  if (plugin) {
    const inFile=join(root,"probe.json"),outFile=join(root,"result.json");
    await writeFile(inFile,JSON.stringify({operation:"probe",plugin}));
    assert.equal(spawnSync(exe,["--vst3-worker",inFile,outFile],{windowsHide:true,timeout:14000}).status,0);
    const cls=JSON.parse(await readFile(outFile,"utf8")).result.classes.find(c=>c.instrument);
    const grant=randomUUID(), grantPath=join(tmpdir(),"reidom-vst-grant-"+grant+".json");
    await writeFile(grantPath,JSON.stringify({plugin,class_id:cls.id,instrument:true,practice_session:session}),{flag:"wx"});
    try { await command("select",{instrument:"vst3",grant}); } finally { await rm(grantPath,{force:true}); }
    await command("notes",{notes:[note]});
    await pcm();
  }
  await command("stop");
  await wait(70);assert.equal(await peak(),0);
  await command("close");
  assert.equal((await reply("practice.notes",{session,notes:[note]})).ok,false);
  assert.deepEqual(await project(),baseline,"practice may not change project, edit mode, or transport");
  console.log("PASS: native PCM, stop, stale session rejection and untouched project", {sf2:Boolean(font),vst3:Boolean(plugin)});
  if (process.env.REIDOM_TEST_IMPORT_PROJECT) {
    const imported=JSON.parse(await readFile(process.env.REIDOM_TEST_IMPORT_PROJECT,"utf8")).project;
    const put=p=>rpc("document.library",{action:"import",project:p});
    const primary=await put(imported);
    assert.equal(primary.id,imported.project_id);
    const duplicate=await put(imported);
    assert.notEqual(duplicate.id,primary.id);
    assert.equal((await reply("document.library",{action:"import",project:{schema:"broken"}})).ok,false);
    assert.deepEqual(await project(),baseline);
    const list=await rpc("document.library",{action:"list"});
    assert.equal(list.length,2);
    await rpc("document.library",{action:"open",id:primary.id});
    const before=await project();
    assert.equal(before.project_id,primary.id);
    for (const t of before.tracks) assert.ok(!t.soundfont?.pack_missing);
    const base={expected_project_id:before.project_id,expected_revision:before.revision,
      sample_rate:44100,bit_depth:16,start_beats:16,end_beats:32,tail_seconds:.25};
    async function exportMix(path, preview) {
      let job=await rpc("project.render_wav",{...base,practice_preview:preview,output_path:path});
      for(let i=0;i<200&&!job.complete;i++){
        await wait(30);job=await rpc("render.status",{job_id:job.job_id});
      }
      assert.equal(job.success,true,JSON.stringify(job));
      return await readFile(path);
    }
    const preview=await exportMix(join(root,"preview.wav"),true);
    const ordinary=await exportMix(join(root,"export.wav"),false);
    const pcmData=bytes=>bytes.subarray(bytes.indexOf(Buffer.from("data"))+8);
    assert.deepEqual(pcmData(preview),pcmData(ordinary));
    assert.ok(pcmData(preview).some(x=>x!==0));
    assert.deepEqual(await project(),before);
    console.log("PASS: import isolated in AI mode, duplicate fork, invalid input rejected, preview PCM equals actual project export");
  }
} finally {
  engine.kill();await exited;
  if (resolve(dirname(root))===resolve(tmpdir()) && basename(root).startsWith("reidom-practice-test-"))
    await rm(root,{recursive:true,force:true});
}
