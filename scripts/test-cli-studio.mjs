import {spawn,execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,writeFileSync,statSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename,dirname,join,resolve} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {once} from "node:events";
import assert from "node:assert/strict";
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const exe=fileURLToPath(new URL("../apps/cli/target/debug/reidom.exe",import.meta.url));
const tempRoot=resolve(tmpdir());
const dir=mkdtempSync(join(tempRoot,"reidom-cli-"));
try {
const file=name=>join(dir,name);
const run=(...args)=>execFileSync(exe,args,{encoding:"utf8",windowsHide:true,timeout:30000});
const project=file("song.reidom");
run("create",project,"Studio smoke","102");
assert.equal(JSON.parse(run("snapshot",project)).ui_snapshot.project.name,"Studio smoke");
writeFileSync(file("add.json"),JSON.stringify({type:"tracks.add",payload:{name:"Lead",instrument:"piano"}}));
run("apply",project,file("add.json"),file("added.reidom"));
assert.equal(JSON.parse(readFileSync(file("added.reidom"))).project.tracks.length,1);
run("demo",file("demo.reidom"));
for (const [mode,ext] of [["render","wav"],["midi","mid"],["export-web","html"]]){
 run(mode,file("demo.reidom"),file("mix."+ext));
 assert.ok(statSync(file("mix."+ext)).size>100);
}
console.log("PASS CLI create, snapshot, apply, demo, WAV, MIDI, HTML");
const browser=await chromium.launch({executablePath:process.env.BROWSER_EXE});
const errors=[];
try{
 const page=await browser.newPage();
 page.setDefaultTimeout(6000);
 page.on("pageerror",e=>{errors.push(e.message);console.log(e.message)});
 await page.goto(pathToFileURL(file("mix.html")).href);
 assert.ok(await page.locator("canvas").count());
 for (const write of [false,true]){
 const child=spawn(exe,["serve",project,"--offline",...(write?["--write"]:[])],{windowsHide:true});
 try{
 const url=(await once(child.stdout,"data"))[0].toString().trim();
 assert.equal((await fetch(new URL("/api/v1",url),{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,403);
 await page.goto(url);
 await page.getByText("Studio smoke",{exact:true}).first().waitFor({state:"attached"});
 if(!write){
 assert.equal(await page.locator("#edit-mode").isVisible(),false);
 const result=await page.evaluate(async()=>{
 const response=await fetch("/api/v1",{method:"POST",headers:{Authorization:"Bearer "+location.hash.split("=")[1],"Content-Type":"application/json"},body:JSON.stringify({name:"engine_edit_mode",args:{mode:"manual"}})});
 return response.json();
 });
 assert.ok(result.error);
 console.log("PASS read-only and missing credentials");
 continue;
 }
 const other=await browser.newPage();
 await other.goto(url);
 await other.locator("#empty-add-track").waitFor({timeout:5000});
 await page.locator("#empty-add-track").click();
 await page.locator(".sound-picker input[name=trackName]").fill("Live keys");
 await page.locator(".sound-picker button[type=submit]").click();
 await page.locator(".arrangement-row").first().waitFor();
 await other.locator(".arrangement-row").first().waitFor({timeout:6000});
 await page.waitForTimeout(1100);
 const saved=JSON.parse(readFileSync(project)).project;
 assert.equal(saved.tracks[0].name,"Live keys");
 console.log("PASS browser create track, sync second window, persist");
 await other.close();
 await page.evaluate(async p=>{
 const {createStudio}=await import("/reidom.js");
 const el=document.createElement("div");el.style="position:fixed;inset:0;z-index:99999";document.body.append(el);
 window.embedded=createStudio({target:el,project:p});
 },saved);
 const frame=page.frameLocator("iframe").last();
 await frame.locator(".arrangement-row").first().waitFor();
 await page.evaluate(p=>window.embedded.update({...p,name:"From host",revision:p.revision+1}),saved);
 await frame.getByText("From host",{exact:true}).first().waitFor({state:"attached"});
 console.log("PASS SDK mount and update");
 await page.evaluate(()=>window.embedded.destroy());
 const empty=JSON.parse(run("snapshot",file("demo.reidom"))).ui_snapshot.project;
 await page.evaluate(async p=>{
   const {createStudio}=await import("/reidom.js");
   const target=document.createElement("div");
   target.style="position:fixed;inset:0;z-index:100000";
   document.body.append(target);
   window.studio=createStudio({target,project:{...p,tracks:[],clips:[]},
     onCommand:cmd=>{window.submitted=cmd;return {...p,revision:p.revision+1}},
     onSave:p=>{window.savedRevision=p.revision}});
 },empty);
 await frame.locator("#empty-add-track").click();
 await frame.locator(".sound-picker button[type=submit]").click();
 await page.waitForFunction(()=>window.savedRevision);
 assert.equal(await page.evaluate(()=>window.submitted.type),"tracks.add");
 console.log("PASS SDK command callback and save acknowledgement");
 }catch(e){console.error((await page.locator("body").innerText()).slice(0,520));throw e}
 finally{child.kill()}
 }
 assert.deepEqual(errors,[]);
}finally{await browser.close()}
} finally {
 if(dirname(dir)===tempRoot && /^reidom-cli-[a-zA-Z0-9]{6}$/.test(basename(dir))){
   rmSync(dir,{recursive:true,maxRetries:5,retryDelay:150});
 }
}
