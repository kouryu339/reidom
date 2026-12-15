import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { phraseText, readPhrase } from "../apps/studio-web/src/shared/note-transfer.js";
const note={pitch:60,velocity:85,channel:1,offset_beats:0,duration_beats:1};
for (const n of [note,{...note,performance:{expression:[[0,.4],[1,1]]}}])
  assert.deepEqual(readPhrase(phraseText([n])),[n]);
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const require=createRequire(new URL("../apps/studio-web/package.json",import.meta.url));
const {build}=createRequire(require.resolve("vite"))("esbuild");
const {outputFiles}=await build({stdin:{contents:`
  import {createPerformanceLane} from "./src/features/piano-roll/performance-lane.js";
  import {createContextMenu} from "./src/shared/context-menu.js";
  import "./src/styles/piano-roll-panel.css";
  import "./src/styles/composer.css";
  import "./src/styles/daylight.css";
  const notes = [1,2].map(id=>({note_id:String(id),start_beats:id,duration_beats:1,velocity:80}));
  const menu = createContextMenu(console.error);
  const lane = createPerformanceLane({panel:document.body,menu,selectedNotes:()=>notes,
    getContext:()=>({manual:true,clip:{clip_id:'a'}}),report:console.error,
    execute:(_,payload)=>{window.edits=payload().edits; notes.forEach((n,i)=>Object.assign(n,window.edits[i]));return true;}});
  lane.render(true,'a');`,resolveDir:new URL("../apps/studio-web",import.meta.url).pathname.replace(/^\/(\w:)/,"$1")},
  bundle:true,write:false,outdir:"out"});
const browser=await chromium.launch({executablePath:process.env.BROWSER_EXE,headless:true});
try {
  for(const width of [1040,420]){
    const page=await browser.newPage({viewport:{width,height:710}});
    page.setDefaultTimeout(3000);
    await page.setContent('<div class="roll-stage" style="position:relative;height:340px;margin-top:240px"></div>');
    for (const f of outputFiles) await (f.path.endsWith(".css")?page.addStyleTag({content:f.text}):page.addScriptTag({content:f.text}));
    const trigger=page.locator(".performance-row > button");
    await trigger.click();
    await page.getByText("渐强",{exact:true}).click();
    assert.equal(await page.evaluate(()=>edits.length),2);
    const graph=page.locator(".performance-graph");
    const box=await graph.boundingBox();
    assert.ok(box.x+box.width<=width);
    await graph.click({position:{x:box.width/2,y:box.height/2}});
    const handle=graph.locator("button").nth(1);
    await handle.press("ArrowUp");
    const pos=await handle.boundingBox();
    await page.mouse.move(pos.x+5,pos.y+5);
    await page.mouse.down();
    await page.mouse.move(pos.x+34,pos.y+10);
    await page.mouse.up();
    assert.ok(await page.evaluate(()=>edits.every(e=>e.performance.expression[1][0]>.5)));
    await trigger.click();
    await page.keyboard.press("Escape");
    assert.ok(await trigger.evaluate(n=>document.activeElement===n));
    await page.close();
  }
  console.log("PASS performance clipboard, multi-note preset, point insertion, keyboard, drag, focus, narrow layout");
} finally {await browser.close();}
