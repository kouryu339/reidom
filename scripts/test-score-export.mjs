import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const dist = resolve(dirname(fileURLToPath(import.meta.url)), "../apps/studio-web/dist");
const csp=JSON.parse(await readFile(resolve(dist,"../src-tauri/tauri.conf.json"),"utf8")).app.security.csp;
const types = { js:"text/javascript", css:"text/css", html:"text/html", svg:"image/svg+xml", png:"image/png" };
const http = createServer(async (request, response) => {
  try {
    const path = new URL(request.url, "http://127.0.0.1").pathname;
    if (path !== "/" && path !== "/practice.html" && !/^\/assets\/[\w.-]+$/.test(path)) { response.writeHead(404).end(); return; }
    const file = path === "/" ? "index.html" : path.slice(1);
    response.writeHead(200, { "Content-Security-Policy":csp, "Content-Type": types[file.split(".").pop()] || "application/octet-stream" });
    response.end(await readFile(resolve(dist, file)));
  } catch { response.end(); }
});
http.listen(0, "127.0.0.1");
await once(http, "listening");
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXE, headless: true,
  args: ["--disable-background-networking", "--disable-component-update"] });


try {
  const project=JSON.parse(await readFile(process.argv[2],"utf8")).document.project;
  Object.assign(project.transport,{position_beats:0,position:"001.1.1",playing:false});
  const output=process.argv[3];
  const page=await browser.newPage({locale:"zh-CN",viewport:{width:1180,height:800}});
  page.setDefaultTimeout(8000);
  page.on("pageerror",e=>console.error(e.message.slice(0,200)));
  page.on("console",m=>{if(m.type()==="error")console.log(m.text().slice(0,200));});
  await page.addInitScript(p=>{
    window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:"main"},currentWebview:{label:"main"}},
      transformCallback:()=>1,unregisterCallback:()=>{},
      invoke:async (cmd,args)=>{
        if(cmd==="engine_apply_command"){
          window.seekRequest=args.command.payload.position_beats;
          throw Error("Read-only fixture");
        }
        if(cmd.startsWith("plugin:"))return 1;
        if(cmd==="engine_snapshot"||cmd==="engine_restore_autosave")return {ui_snapshot:{project:p,selection:{tracks:[],selected_note_ids:[],selected_clip_ids:[],selected_track_ids:[]}}};
        throw Error("Offline fixture");
      }};
  },project);
  await page.goto("http://127.0.0.1:"+http.address().port);
  await page.waitForFunction(name=>document.body.textContent.includes(name),project.name);
  await page.click(".score-switch button:last-child");
  await page.waitForSelector(".score-paper .current-bar",{timeout:15000});
  assert.ok(await page.locator("#edit-mode").isHidden());
  assert.ok(await page.locator("#undo-command").isHidden());
  await page.screenshot({path:resolve(output,"reader.png")});
  const bar=page.locator(".score-modes button");
  const follow=page.locator('.score-bar [data-chrome-label="scoreFollow"]');
  const zoom=page.locator(".score-zoom button");
  const width=()=>page.locator(".score-paper > svg").evaluate(el=>el.getBoundingClientRect().width);
  const initial=await width();
  await zoom.last().click();
  assert.ok(Math.abs(await width()-initial*1.1)<1);
  assert.deepEqual(await page.locator(".score-paper").evaluate(el=>[el.scrollLeft,el.scrollTop]),[0,0]);
  await page.locator("#studio-language").selectOption("en");
  assert.equal(await page.locator("#ui-language").inputValue(),"en");
  assert.equal(await zoom.nth(1).textContent(),"110%");
  assert.equal(await bar.first().textContent(),"Full score");
  await page.locator("#studio-language").selectOption("zh-CN");
  await page.keyboard.press("Control+0");
  assert.equal(await width(),initial);
  await zoom.first().click();
  assert.ok(Math.abs(await width()-initial*.9)<1);
  await zoom.nth(1).click();
  assert.equal(await width(),initial);
  const toggle=page.locator(".score-bar [data-score-chords]");
  if(project.chords?.some(c=>c.start_beats===0)){
    const chord=page.locator('.score-paper [id^="rdh-0-"].playing').first();
    await chord.waitFor();
    assert.ok(await chord.evaluate(el=>{
      const staff=el.closest(".measure").querySelectorAll(".staff");
      return el.getBoundingClientRect().top>staff[staff.length-1].getBoundingClientRect().top;
    }));
    await toggle.click();
    await page.waitForSelector(".score-paper .current-bar");
    assert.equal(await page.locator(".score-paper .harm").count(),0);
    await page.click('.score-bar [data-chrome-label="scoreStart"]');
    assert.equal(await page.locator(".score-dialog [data-score-chords]").getAttribute("aria-pressed"),"false");
    await page.keyboard.press("Escape");
    await toggle.click();
    await chord.waitFor();
    console.log("PASS chord highlighter, toggle and PDF preference");
  }
  await page.locator(".score-pages button:last-child").click();
  await page.waitForSelector(".score-paper svg");
  assert.equal(await follow.getAttribute("aria-pressed"),"false");
  await follow.click();
  await page.waitForSelector(".score-paper .current-bar");
  await bar.nth(1).click();
  await page.waitForSelector(".score-paper .current-bar");
  await bar.nth(2).click();
  await page.waitForSelector(".score-paper .current-bar");
  await page.locator('.score-paper [id^="rdn-"] .notehead').first().click();
  await page.waitForFunction(()=>Number.isFinite(window.seekRequest));
  await page.click(".score-switch button:first-child");
  assert.ok(await page.locator("#edit-mode").isVisible());
  assert.ok(await page.locator(".arrangement-panel").isVisible());
  console.log("PASS reader");
  await page.click("#project-menu summary");
  await page.click("#export-wav");
  await page.locator(".wav-export [name=format]").selectOption("mp3",{force:true});
  assert.deepEqual(await page.locator(".wav-export form").evaluate(f=>[f.elements.format.value,f.elements.rate.options[2].disabled,f.elements.depth.closest("label").hidden]),["mp3",true,true]);
  await page.locator(".wav-export [name=format]").selectOption("flac",{force:true});
  await page.locator(".wav-export [name=mode]").selectOption("stems",{force:true});
  assert.equal(await page.locator(".wav-export [name=format]").inputValue(),"wav");
  await page.keyboard.press("Escape");
  console.log("PASS audio formats");
  const open=async()=>{
    await page.click("#project-menu summary");
    await page.click("#export-score");
    await page.waitForSelector(".score-dialog");
  };
  await open();
  await page.keyboard.press("Escape");
  await page.waitForFunction(()=>document.activeElement===document.querySelector("#project-menu summary"));
  await open();
  await page.click(".score-dialog button[type=submit]");
  await page.click(".score-dialog [data-dialog-close]");
  await page.waitForSelector(".score-dialog",{state:"detached"});
  for(const mode of ["ensemble","piano"]){
    await open();
    const d=page.locator(".score-dialog");
    const submit=d.locator("button[type=submit]");
    const pickup=d.locator("[data-pickup]");
    if(await pickup.isVisible()){
      await pickup.click();
      assert.equal(await pickup.getAttribute("aria-pressed"),"false");
      await pickup.click();
    }
    await d.locator(".score-actions button").nth(1).click();
    assert.ok(await submit.isDisabled());
    if(mode==="piano")await page.setViewportSize({width:520,height:680});
    await d.locator(".score-actions button").nth(mode==="piano"?2:0).click();
    assert.ok(await submit.isEnabled());
    await d.screenshot({path:resolve(output,mode+".png")});
    const result=page.waitForEvent("download",{timeout:90000});
    await submit.click();
    const fail=d.locator("[data-dialog-status][data-error]").waitFor({timeout:91000}).then(async()=>{throw Error(await d.innerText())});
    const download=await Promise.race([result,fail]);
    await download.saveAs(resolve(output,mode+".pdf"));
    console.log("PASS",mode,download.suggestedFilename());
  }
}finally{await browser.close();http.close();}
