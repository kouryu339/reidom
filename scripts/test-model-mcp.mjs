// Run with the desktop open and a local vocal clip. No project edits.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
const mcp=process.argv[4]
  ? {command:process.argv[4],args:["mcp","--workspace",process.argv[5]]}
  : JSON.parse(await readFile(join(process.env.APPDATA,"ai.reidom.console/integrations/agent-setup.json"),"utf8")).mcp;
const child=spawn(mcp.command,mcp.args,{windowsHide:true,stdio:["pipe","pipe","inherit"]});
const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
let id=0;
async function send(method,params={},notify=false){
  child.stdin.write(JSON.stringify({jsonrpc:"2.0",method,params,...(notify?{}:{id:++id})})+"\n");
  if(notify)return;
  const reply=JSON.parse((await lines.next()).value);
  assert.equal(reply.id,id);
  assert.ok(reply.result,JSON.stringify(reply.error));
  return reply.result;
}
async function call(args,fail=false){
  const r=await send("tools/call",{name:"local_models",arguments:args});
  assert.equal(r.isError,fail,JSON.stringify(r.structuredContent));
  return r.structuredContent;
}
try {
  await send("initialize",{protocolVersion:"2025-11-25"});
  await send("notifications/initialized",{},true);
  assert.ok((await send("tools/list")).tools.some(t=>t.name==="local_models"));
  const {models}=await call({action:"list"});
  console.log(models);
  await call({action:"download",model:"invalid"},true);
  await call({action:"transcribe",model:"game-medium",path:"../invalid.wav"},true);
  const model=process.argv[3]||models.find(m=>m.ready)?.id;
  assert.ok(model);
  async function finish(job){
  for(let i=0;i<600&&job.state==="running";i++){
    await delay(1000);
    job=await call({action:"status",job_id:job.id});
  }
  assert.equal(job.state,"complete",JSON.stringify(job));
  return job;
  }
  const install=await call({action:"download",model});
  if(install.state!=="ready") await finish(install);
  const job=await finish(await call({action:"transcribe",model,path:process.argv[2],bpm:75}));
  const data=JSON.parse(await readFile(job.result.notes_path,"utf8"));
  assert.equal(data.notes.length,job.result.note_count);
  assert.equal(data.model,model);
  if(model==="oaf-drums"){
    assert.equal(data.channel,10);
    assert.ok(data.notes.length>0);
    assert.ok(data.notes.every(n=>[36,38,48,42,51,53,49,75].includes(n.pitch)&&n.velocity>0&&n.velocity<=127&&n.end_seconds>n.start_seconds));
    console.log("Kit keys", [...new Set(data.notes.map(n=>n.pitch))]);
  }
  if(model==="basic-pitch")assert.ok(data.notes.every(n=>n.velocity>0&&n.velocity<=127&&n.end_seconds>n.start_seconds));
  assert.equal((await readFile(job.result.midi_path)).subarray(0,4).toString(),"MThd");
  console.log("PASS",job.result);
}finally{child.stdin.end();child.kill();}
