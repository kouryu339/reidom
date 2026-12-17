import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Optional Windows UI smoke test. Supply an installed Playwright module and browser
// through PLAYWRIGHT_MODULE / BROWSER_EXE; no model or actual project is contacted.
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const dist = resolve(dirname(fileURLToPath(import.meta.url)), "../apps/studio-web/dist");
const types = { js:"text/javascript", css:"text/css", html:"text/html", svg:"image/svg+xml", png:"image/png" };
const http = createServer(async (request, response) => {
  try {
    const path = new URL(request.url, "http://127.0.0.1").pathname;
    if (path !== "/" && path !== "/practice.html" && !/^\/assets\/[\w.-]+$/.test(path)) { response.writeHead(404).end(); return; }
    const file = path === "/" ? "index.html" : path.slice(1);
    response.writeHead(200, { "Content-Type": types[file.split(".").pop()] || "application/octet-stream" });
    response.end(await readFile(resolve(dist, file)));
  } catch { response.end(); }
});
http.listen(0, "127.0.0.1");
await once(http, "listening");
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXE, headless: true,
  args: ["--disable-background-networking", "--disable-component-update"] });

try {
  for(const width of [1180, 520]) {
    const page=await browser.newPage({viewport:{width,height:740},locale:"zh-CN"});
    page.setDefaultTimeout(4000);
    await page.addInitScript(()=>{
      let saved=false;
      let job=null,ready=false,attempt=0;
      window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:"main"},currentWebview:{label:"main"}},
        transformCallback:()=>1,
        invoke:async(cmd,args)=>{
          if(cmd.startsWith("plugin:") || cmd==="take_launch_target")return null;
          if(cmd==="engine_device_settings")return {
            audio:{output_device:"Studio USB",sample_rate:48000,buffer_size:256},
            midi_inputs:[{id:"keys",name:"Stage Piano",enabled:false}]
          };
          if(cmd==="local_models"){
            const {action,model}=args.request;
            if(action==="download"){
              attempt++;
              job=attempt===1 ? {model,state:"failed",result:{error:"download interrupted"}} : {model,state:"running",action,progress:24};
              return job;
            }
            if(action==="transcribe")job={model,state:"complete",result:{midi_path:"E:/Models/melody.mid",note_count:17}};
            if (action==="transcribe" && model==="oaf-drums") window.drumRequest=args.request;
            const state={models:["game-small","game-medium","game-large","basic-pitch","oaf-drums"].map((id,i)=>({id,version:i===4?"569400":i===3?"0.4.0":"1.0.3",bytes:[45676364,179775226,361619205,230444,5966247][i],polyphonic:i>=3,ready:id==="oaf-drums"||ready&&id==="game-medium"})),
              directory:"E:/Models/"+"long-path-".repeat(9),job};
            if(job?.state==="running"){ready=true;job={model:job.model,state:"complete",result:{installed:true}};}
            return state;
          }
          if(cmd==="disband_credential"){
            if(args.action==="save")saved=!!args.key;
            if(args.action==="remove")saved=false;
            return saved;
          }
          throw Error("Offline fixture");
        }};
    });
    await page.goto("http://127.0.0.1:"+http.address().port);
    await page.click("#system-settings");
    await page.click("[data-settings-tab=devices]");
    await page.locator("[data-audio-format]").filter({hasText:"48 kHz"}).waitFor();
    await page.click("summary:has([data-input-count])");
    const inputSwitch=page.locator("#midi-input-list [role=switch]");
    await inputSwitch.check();
    assert.match(await page.locator("[data-input-count]").innerText(),/1.*1/);
    assert.ok(await page.locator("#device-settings-form [type=submit]").isEnabled());
    await page.click("#system-settings-dialog .settings-close");
    await page.waitForFunction(()=>document.activeElement===document.querySelector("#system-settings"));
    await page.click("#system-settings");
    await page.click("[data-settings-tab=local]");
    const local=page.locator("#settings-local");
    const medium=local.locator('[data-id="game-medium"] button');
    assert.match(await local.locator('[data-id="basic-pitch"]').innerText(),/230 KB/);
    await medium.click();
    await local.getByText("download interrupted").waitFor();
    await medium.click();
    await local.locator("progress").waitFor();
    await local.locator("progress").waitFor({state:"hidden"});
    await medium.press("Enter");
    await local.locator(".model-copy").waitFor();
    const drums=local.locator('[data-id="oaf-drums"]');
    assert.match(await drums.innerText(),/OaF Drums[\s\S]*6 MB/);
    await drums.locator("button").click();
    assert.equal(await page.evaluate(()=>"language" in window.drumRequest),false);
    if (process.env.REIDOM_MODEL_CAPTURE) await local.screenshot({path:process.env.REIDOM_MODEL_CAPTURE+width+".png"});
    await local.locator("select").click();
    await page.keyboard.press("Escape");
    assert.ok(await local.isVisible());
    assert.ok(await local.evaluate(el=>el.scrollWidth<=el.clientWidth),await local.evaluate(el=>[el.clientWidth,el.scrollWidth,...[...el.children].map(c=>c.clientWidth)].join(",")));
    await page.click("[data-settings-tab=stems]");
    const input=page.locator("#disband-settings input");
    await input.fill("test-only");
    await input.press("Enter");
    const remove=page.locator("#disband-settings [data-remove]");
    await remove.waitFor();
    assert.equal(await input.inputValue(),"");
    assert.ok(await page.locator("#settings-stems").evaluate(el=>el.scrollWidth<=el.clientWidth));
    await remove.click();
    await remove.click();
    await remove.waitFor({state:"hidden"});
    await page.keyboard.press("Escape");
    await page.waitForSelector("#system-settings-dialog",{state:"hidden"});
    await page.close();
    console.log("PASS settings",width);
  }
} finally {await browser.close(); http.close();}
