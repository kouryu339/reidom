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
  for (const [width, height] of [[1920, 1017], [1440, 900], [1180, 760]]) {
    const page = await browser.newPage({ viewport: { width, height }, locale:"zh-CN" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.stack ?? error.message));
    await page.context().route("**/practice.html", async route => {
      const body=(await readFile(resolve(dist,"practice.html"),"utf8")).replace("<head>", "<head><script>("+
        (() => {
        window.practiceCalls=[];
        window.__TAURI_INTERNALS__ = {invoke: async (command, args) => {
          window.practiceCalls.push({command,args});
          if (command==="list_sound_packs") return [{id:"local.fixture",installed:true,preset:0,label:"Kaili Dence",library:"Solo Clarinet",family:"woodwinds"}];
          if (command==="practice_excerpt") {
            const bytes = new ArrayBuffer(44+88200), wav=new DataView(bytes);
            for (const [i,s] of [[0,"RIFF"],[8,"WAVEfmt "],[36,"data"]])
              [...s].forEach((x,j)=>wav.setUint8(i+j,x.charCodeAt(0)));
            wav.setUint32(4,bytes.byteLength-8,true);wav.setUint32(16,16,true);
            wav.setUint16(20,1,true);wav.setUint16(22,1,true);wav.setUint32(24,44100,true);
            wav.setUint32(28,88200,true);wav.setUint16(32,2,true);wav.setUint16(34,16,true);
            wav.setUint32(40,88200,true);
            for(let i=0;i<44100;i++)wav.setInt16(44+2*i,600*Math.sin(i*440/44100*2*Math.PI),true);
            return bytes;
          }
          if (command==="vst3_choose") return {session:"plugin-selection",classes:[{id:"fx",name:"Effect",instrument:false},{id:"synth",name:"Fixture synth",instrument:true}]};
          if (command==="plugin:window|close") window.close();
          return {};
        },metadata:{currentWindow:{label:"practice"},currentWebview:{label:"practice"}}};
        }).toString()+")();</script>");
      await route.fulfill({contentType:"text/html",body});
    });
    await page.addInitScript(({ chordMode, agentSetup, manualFlow, settingsFlow, soundsFlow, rangeFlow, vst3Flow, followFlow, noOrbit, restartFlow }) => {
      const fixture = {
        project_id: "fixture-music", revision: 12, name: "音乐草稿验收", key_signature: "C major",
        tracks: ["贝斯","鼓组","吉他"].map((name,i) => ({ name, track_id:"track"+i,
          instrument_ref:["bass","drums","guitar"][i], volume:.8, pan:0 })),
        clips: [0,1,2].map(i => ({ clip_id:"clip"+i, name:"片段"+(i+1), track_id:"track"+i,
          start_beats:4 * i, duration_beats:4, notes:[{ note_id:"note"+i, pitch:48+i, velocity:81,
            start_beats:4*i + .5, duration_beats:.25 }] })),
        sections:[{id:"section-1",name:"前奏",start_beats:0,duration_beats:8}],
        chords:[{id:"chord-1",name:"C",start_beats:0,duration_beats:4}], markers:[],
        tempo_map:[{start_beats:0,bpm:120},{start_beats:8,bpm:92.5}],
        time_signatures:[{start_beats:0,numerator:4,denominator:4},{start_beats:8,numerator:6,denominator:8}],
        editing:{mode:"ai",edit_epoch:1},
        transport:{ tempo:120, position_beats:0, playing:false, recording:false },
      };
      fixture.clips[0].notes[0].duration_beats = 1.25;
      fixture.clips[0].notes.push({ note_id:"note-extra", pitch:48, velocity:95, start_beats:1.75, duration_beats:.5 });
      if (rangeFlow) {
        Object.assign(fixture.tracks[0], {name:"短弓小提琴",instrument_ref:"starter.violin_short",
          playable_keys:"0".repeat(55)+"1".repeat(42)+"0".repeat(31)});
        fixture.clips[0].notes = [111,123,119].map((pitch,i)=>({note_id:"outside-"+i,
          pitch, velocity:96, start_beats:i, duration_beats:0.75}));
        Object.assign(fixture.clips[1],{track_id:"track0",notes:[]});
      }
      if (chordMode) {
        const pitches = chordMode === "broken" ? [58,61,65,68] :
          chordMode === "unmatched" ? [60,61,62,63] : [57,61,64,69];
        fixture.clips[0].notes = pitches.map((pitch, i) => ({
          note_id:"chord-note" + i, pitch, velocity:81, start_beats:chordMode === "broken" ? i : .5, duration_beats:1,
        }));
      }
      if (agentSetup) {
        Object.assign(fixture, { project_id:"empty", tracks:[], clips:[], sections:[], chords:[] });
      }
      if (manualFlow) {
        Object.assign(fixture, {tracks:[], clips:[], sections:[], chords:[], time_signatures:[{start_beats:0,numerator:4,denominator:4}]});
      }
      let editSelection = { tracks:[], range:{start_beats:0,end_beats:0}, selected_track_ids:[], selected_clip_ids:[], selected_note_ids:[] };
      let setupAttempts = 0;
      const pack = {id:"local."+"a".repeat(64),label:"Fixture bass",library:"Demo",family:"unknown",preset:33,installed:false};
      let providerSaveAttempts = 0;
      let providerDefinitions = settingsFlow ? {providers:[{uid:1,name:"Studio provider",base_url:"https://example.invalid/v1"}],
        models:[{uid:1001,provider_uid:1,model_id:"fixture-model"}],current_model_uid:1001} : {providers:[],models:[]};
      let callback = 0;
      const callbacks = new Map();
      const eventHandlers = new Map();
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
        unregisterListener(_event,id) {
          callbacks.delete(eventHandlers.get(id));
          eventHandlers.delete(id);
        },
      };
      let closeCallback;
      window.calls = [];
      window.studioFixture = {project:fixture, generation:4, libraryName:"Before"};
      if (followFlow) {
        fixture.time_signatures = [{start_beats:0,numerator:6,denominator:8}];
        fixture.clips[0].duration_beats = 240;
        fixture.clips[0].notes = Array.from({length:480},(_,i)=>({
          note_id:"n"+i, pitch:60+i%12, velocity:90, start_beats:i/2, duration_beats:.25
        }));
      }
      const audio = {follow_system_output:true, output_device:"Fixture headphones", sample_rate:48000,
        buffer_size:480, output_devices:[{name:"Fixture headphones"},{name:"Fixture speakers"}],
        sample_rates:[48000], buffer_sizes:[480]};
      window.__TAURI_INTERNALS__ = { metadata: { currentWindow:{ label:"main" }, currentWebview:{ label:"main" } },
        transformCallback: handler => { callbacks.set(++callback, handler); return callback; }, invoke: async (command, payload) => {
          window.calls.push({ command, payload });
          switch (command) {
            case "portable_status": return {supported:restartFlow};
            case "check_update": return {current:"0.1.4", latest:"0.1.5", update_available:restartFlow, checked_at:1700000000};
            case "prepare_update": return payload.target;
            case "restart_update":
              if (!window.retryRestart) { window.retryRestart=true; throw "Close the practice room first"; }
              return;
            case "open_practice_room": window.open("/practice.html","practice-test","popup,width=960,height=620")?.focus(); return;
            case "engine_snapshot": return { ui_snapshot:{ project:structuredClone(fixture), selection:structuredClone(editSelection) } };
            case "engine_restore_autosave": return null;
            case "list_sound_packs": return soundsFlow ? [structuredClone(pack)] : [];
            case "choose_sound_packs_directory": return "E:/Audio/Sounds";
            case "import_sound_source": pack.installed = true; return {id:pack.id,label:"Demo",count:1};
            case "vst3_choose": return {session:"scan",classes:[
              {id:"test-effect",name:"Fixture EQ",instrument:false},
              {id:"test-synth",name:"Fixture Synth",instrument:true},
            ]};
            case "vst3_track": {
              if (!vst3Flow) throw new Error("Unexpected VST3 operation");
              const field=payload.target.instrument?"vst3_instrument":"vst3";
              if (payload.action==="attach") {
                if (payload.classId!==(payload.target.instrument?"test-synth":"test-effect")) throw new Error("Wrong plugin class");
                fixture.tracks[0][field]={id:field,class_id:payload.classId,name:"Fixture Synth",active:true,has_editor:true,bypass:false};
              } else if (payload.action==="bypass") fixture.tracks[0][field].bypass=!fixture.tracks[0][field].bypass;
              ++fixture.revision;
              return {ui_snapshot:{project:structuredClone(fixture),selection:editSelection}};
            }
            case "engine_command_log": return {project_id:fixture.project_id,entries:[{
              type:"notes.quantize",base_revision:fixture.revision-1,result_revision:fixture.revision,source:"user",
            }]};
            case "agent_setup":
              if (++setupAttempts === 1) throw new Error("fixture: setup not ready");
              return { prompt:payload.locale === "en"
                ? "Follow the SKILL.md to install the Reidom skill.\n\nSkill directory: C:/fixture/integrations/skills/reidom"
                : "请安装 Reidom Skill 并验证本机连接。\n\nSkill 目录：C:/fixture/integrations/skills/reidom" };
            case "engine_apply_command": {
              const { type, payload:change } = payload.command;
              if (vst3Flow && type==="effects.set_state") {
                const track=fixture.tracks.find(t=>t.track_id===change.track_id);
                track.effects ??= {};
                track.effects[change.effect]={enabled:change.enabled};
                fixture.revision++;
                return {snapshot:{ui_snapshot:{project:structuredClone(fixture),selection:editSelection}}};
              }
              if (vst3Flow && type==="routes.set_state") {
                Object.assign(fixture.tracks.find(t=>t.track_id===change.track_id),change.state);
                fixture.revision++;
                return {snapshot:{ui_snapshot:{project:structuredClone(fixture),selection:editSelection}}};
              }
              if ((rangeFlow || followFlow || vst3Flow) && type === "transport.set_state" && typeof change.playing === "boolean") {
                Object.assign(fixture.transport, change);
                return {snapshot:{ui_snapshot:{project:structuredClone(fixture),selection:editSelection}}};
              }
              if (type === "transport.set_state" && Number.isFinite(change.position_beats)) {
                fixture.transport.position_beats = change.position_beats;
                return { snapshot:{ ui_snapshot:{ project:fixture } } };
              }
              if (manualFlow && ["tracks.add","clips.create","notes.add","notes.quantize"].includes(type)) {
                if (fixture.editing.mode !== "manual") throw new Error("fixture: mutation in read-only mode");
                const addClip = (trackId, name) => fixture.clips.push({ clip_id:`new-clip-${fixture.clips.length}`,
                  track_id:trackId, name, start_beats:change.start_beats, duration_beats:change.duration_beats, notes:[] });
                if (type === "tracks.add") {
                  const id = `new-track-${fixture.tracks.length}`;
                  fixture.tracks.push({ track_id:id, name:change.name, instrument_ref:change.instrument, volume:.8, pan:0 });
                  if (change.create_clip !== false) addClip(id, change.name + " 片段");
                  editSelection = {...editSelection,selected_track_ids:[id],selected_clip_ids:[],selected_note_ids:[]};
                } else if (type === "clips.create") addClip(change.track_id,change.name);
                else if (type === "notes.add") {
                  const clip = fixture.clips.find(item => item.clip_id === change.clip_id);
                  const id = `new-note-${clip.notes.length}`;
                  clip.notes.push({...change,note_id:id});
                  editSelection = {...editSelection,selected_note_ids:[id],selected_clip_ids:[]};
                } else for (const clip of fixture.clips) for (const note of clip.notes) {
                  if (change.note_ids.includes(note.note_id)) note.start_beats = Math.round(note.start_beats/change.grid_beats)*change.grid_beats;
                }
                ++fixture.revision;
                return {snapshot:{ui_snapshot:{project:fixture,selection:editSelection}}};
              }
              if (type !== "selection.set") throw new Error("Unexpected editing command: " + type);
              const selection = {
                selected_track_ids:change.track_ids || [], selected_clip_ids:change.clip_ids || [],
                selected_note_ids:change.note_ids || [], tracks:[], range:{start_beats:0,end_beats:0},
              };
              if (manualFlow) editSelection = selection;
              return {snapshot:{ui_snapshot:{project:fixture,selection}}};
            }
            case "engine_edit_mode":
              fixture.editing = { mode:payload.mode, edit_epoch:fixture.editing.edit_epoch+1 };
              return { ui_snapshot:{ project:fixture } };
            case "get_instance_status": return noOrbit ? {healthy:false,runtime_mode:"no-orbit"} :
              { healthy:true, runtime:"mock", runtime_mode:"embedded-ai-runtime" };
            case "ai_prepare_conversation": return { conversation_id:"conv_fixture" };
            case "ai_runtime_snapshot": return { conversation_state:"waiting", revision:1, records:[] };
            case "ai_conversation_history": return { items:[
              { archiveId:"archive-a", runtimeConversationId:"conv_fixture", instanceState:"current",
                status:"running", title:"当前编曲", preview:"参考贝斯走向", updatedAt:"2026-11-30T01:00:00Z" },
              { archiveId:"archive-b", instanceState:"data_only", status:"data_only",
                title:"上一版草稿", preview:"试写间奏", updatedAt:"2026-11-29T01:00:00Z" },
            ] };
            case "ai_get_provider_definitions": return structuredClone(providerDefinitions);
            case "ai_configure_providers": {
              if (++providerSaveAttempts === 1) throw "Fixture: provider rejected";
              const next = JSON.parse(payload.input);
              providerDefinitions = {providers:next.providers.map(({id,name,base_url}) => ({uid:id,name,base_url})),
                models:next.providers.flatMap(({id,enabled_models}) => enabled_models.map(model => ({...model,provider_uid:id}))),
                current_model_uid:next.current_model_uid};
              return {accepted:true};
            }
            case "engine_transport_state":
              return {project_id:fixture.project_id,revision:fixture.revision,edit_epoch:fixture.editing.edit_epoch,
                transport:structuredClone(fixture.transport),beat:followFlow ? fixture.transport.position_beats : ++fixture.transport.position_beats/16};
            case "engine_audio_telemetry": return {project_id:fixture.project_id, revision:fixture.revision,
              edit_epoch:fixture.editing.edit_epoch, library_generation:window.studioFixture.generation, tracks:[]};
            case "engine_device_settings": return {audio:structuredClone(audio),midi_inputs:[]};
            case "engine_configure_devices":
              audio.follow_system_output=payload.followSystemOutput;
              audio.output_device=payload.followSystemOutput?"Fixture headphones":payload.outputDevice;
              return {audio:structuredClone(audio),midi_inputs:[]};
            case "plugin:window|is_maximized": return false;
            case "plugin:window|close": void callbacks.get(closeCallback)?.({event:"tauri://close-requested",id:1}); return;
            case "engine_import_project":
              if (payload.project.schema!=="reidom-project/v1") throw Error("Invalid project");
              window.studioFixture.imported={id:"imported-fixture",name:payload.project.name,track_count:1,updated_at:2};
              return {saved:true,id:"imported-fixture",name:payload.project.name};
            case "project_library": return [...(window.studioFixture.imported ? [window.studioFixture.imported] : []), {id:"external",name:window.studioFixture.libraryName,track_count:1,updated_at:1},...Array.from({ length:40 }, (_, i) => ({
              id:"project-"+i, name:"项目 "+i, track_count:3, updated_at:new Date(2026, 1, 1).toISOString(),
            }))];
            case "ai_pending_messages": return [];
            case "ai_send_message": return { accepted:true, command_id:"sent-test" };
            case "plugin:event|listen":
              if (payload.event === "tauri://close-requested") closeCallback = payload.handler;
              eventHandlers.set(++callback,payload.handler);
              return callback;
            default: return {};
          }
        } };
    }, { chordMode:process.env.REIDOM_CHORD_ONLY || "", agentSetup:Boolean(process.env.REIDOM_AGENT_ONLY),
      followFlow:Boolean(process.env.REIDOM_FOLLOW_ONLY),
      noOrbit:Boolean(process.env.REIDOM_NO_ORBIT_ONLY),
      manualFlow:Boolean(process.env.REIDOM_MANUAL_FLOW_ONLY || process.env.REIDOM_SOUNDS_ONLY),
      restartFlow:Boolean(process.env.REIDOM_RESTART_ONLY),
      settingsFlow:Boolean(process.env.REIDOM_SETTINGS_ONLY), soundsFlow:Boolean(process.env.REIDOM_SOUNDS_ONLY),
      rangeFlow:Boolean(process.env.REIDOM_RANGE_ONLY), vst3Flow:Boolean(process.env.REIDOM_VST3_UI_ONLY) });
    await page.goto(`http://127.0.0.1:${http.address().port}`);
    if (process.env.REIDOM_NO_ORBIT_ONLY) {
      await page.locator("#without-orbit").waitFor();
      assert.equal(await page.locator("#without-orbit strong").textContent(),"无 Orbit 模式");
      assert.equal(await page.locator("#conversation").isVisible(),false);
      await page.locator("#system-settings").click();
      await page.locator("#orbit-settings-note").waitFor();
      assert.equal(await page.locator("#settings-provider-form").isVisible(),false);
      await page.keyboard.press("Escape");
      await page.locator('.clip[data-clip-id="clip0"]').press("Enter");
      await page.locator("#piano-roll").waitFor();
      await page.locator('[data-transport="play"]').first().click();
      await page.waitForFunction(()=>window.calls.some(c=>c.payload?.command?.payload?.playing===true));
      assert.deepEqual(await page.evaluate(()=>window.calls.filter(c=>["ai_prepare_conversation","ai_get_provider_definitions"].includes(c.command))),[]);
      assert.deepEqual(errors,[]);
      await page.close();
      continue;
    }
    if (process.env.REIDOM_FOLLOW_ONLY) {
      if (width === 1180) await page.emulateMedia({reducedMotion:"reduce"});
      const clip = page.locator('.clip[data-clip-id="clip0"]');
      await clip.press("Enter");
      const roll = page.locator("#piano-roll");
      await roll.waitFor();
      const thumbWidth = () => roll.evaluate(c=>{
        const ctx=c.getContext("2d");
        const pixels=ctx.getImageData(0,0,c.width,c.height).data;
        let max=0,run=0;
        for(let i=0;i<pixels.length;i+=4){
          run=pixels[i]===130 && pixels[i+1]===158 && pixels[i+2]===146 ? run+1 : 0;
          max=Math.max(max,run);
        }
        return max;
      });
      const initialThumb = await thumbWidth();
      const canvasWidth = await roll.evaluate(c=>c.width);
      assert(initialThumb > 0 && initialThumb < canvasWidth*.15, "long clip opens at editing scale");
      const playButton = page.locator('[data-transport="play"]').first();
      await playButton.click();
      const move = beat=>page.evaluate(b=>window.studioFixture.project.transport.position_beats=b,beat);
      await move(185);
      await page.waitForFunction(()=>document.querySelector("#arrangement-grid").scrollLeft>0 &&
        !document.querySelector("#roll-playhead").hidden &&
        parseFloat(document.querySelector("#bar-scale .arrangement-playhead").style.left)===185*32);
      const preview = await clip.locator("em svg path").evaluate(p=>({
        stroke:getComputedStyle(p).stroke, width:p.getBBox().width
      }));
      assert.notEqual(preview.stroke,"none");
      assert(preview.width>7600);
      const grid = page.locator("#arrangement-grid");
      const edge = await grid.evaluate(g=>(g.scrollLeft+(g.clientWidth-g.querySelector(".clip-lane").offsetLeft)*.9)/32);
      const before = await grid.evaluate(g=>g.scrollLeft);
      await move(edge-.2);
      await page.waitForFunction(x=>Math.abs(parseFloat(document.querySelector("#bar-scale .arrangement-playhead").style.left)-x)<.1,(edge-.2)*32);
      await move(edge+.1);
      await page.waitForFunction(x=>document.querySelector("#arrangement-grid").scrollLeft>x,before);
      if (process.env.REIDOM_FOLLOW_CAPTURE && width===1440)
        await page.screenshot({path:process.env.REIDOM_FOLLOW_CAPTURE});
      await grid.evaluate(g=>g.scrollLeft=100);
      await move(edge+.25);
      await page.waitForFunction(x=>Math.abs(parseFloat(document.querySelector("#bar-scale .arrangement-playhead").style.left)-x)<.1,(edge+.25)*32);
      assert.equal(await grid.evaluate(g=>g.scrollLeft),100);
      await move(0);
      await page.waitForFunction(()=>document.querySelector("#arrangement-grid").scrollLeft===0 && !document.querySelector("#roll-playhead").hidden);
      await playButton.click();
      await page.waitForFunction(()=>document.querySelector('[data-transport="play"]').getAttribute("aria-pressed")==="false");
      assert.deepEqual(errors,[]);
      await page.locator('[data-roll-menu="view"] summary').click();
      await page.locator('[data-view="fit"]').click();
      assert(await thumbWidth() > canvasWidth*.8, "explicit Fit shows whole clip");
      console.log("PASS preview, initial scale, fit and follow",width);
      await page.close();
      continue;
    }
    async function selectLanguage(language) {
      await page.locator("#system-settings").click();
      await page.locator('[data-settings-tab="general"]').click();
      await page.locator("#ui-language").selectOption(language);
      await page.keyboard.press("Escape");
      await page.locator("#system-settings-dialog").waitFor({state:"hidden"});
    }
    if (process.env.REIDOM_SOUNDS_ONLY) {
      assert.equal(await page.locator('[data-settings-tab="sounds"]').count(),0);
      await page.getByText("配置",{exact:true}).click();
      await page.getByRole("button",{name:"导入本地音源…"}).click();
      await page.waitForFunction(()=>window.calls.some(c=>c.command==="import_sound_source"));
      await page.getByRole("button",{name:"添加第一条轨道"}).click();
      const picker = page.getByRole("dialog",{name:"添加轨道"});
      await picker.getByRole("button",{name:"弦乐",exact:true}).click();
      assert.ok(await picker.getByRole("radio",{name:/大提琴组/}).isVisible());
      assert.equal(await picker.getByRole("radio",{name:"长笛",exact:true}).count(),0);
      await picker.getByRole("button",{name:"木管",exact:true}).click();
      assert.ok(await picker.getByRole("radio",{name:"长笛",exact:true}).isVisible());
      await picker.getByRole("button",{name:"铜管",exact:true}).click();
      assert.ok(await picker.getByRole("radio",{name:"圆号",exact:true}).isVisible());
      assert.ok(await picker.locator(".instrument-filters").evaluate(el=>el.scrollWidth<=el.clientWidth));
      await picker.getByRole("button",{name:"吉他",exact:true}).click();
      assert.ok(await picker.getByRole("radio",{name:"尼龙吉他"}).isVisible());
      assert.ok(await picker.getByRole("radio",{name:"钢弦木吉他",exact:true}).isVisible());
      assert.ok(await picker.getByRole("radio",{name:"清音电吉他",exact:true}).isVisible());
      assert.equal(await picker.getByRole("radio",{name:/Disklavier/}).count(),0);
      await picker.getByRole("button",{name:"钢琴",exact:true}).click();
      assert.ok(await picker.getByRole("radio",{name:"Wurlitzer 电钢琴",exact:true}).isVisible());
      await picker.getByRole("button",{name:"自定义音源",exact:true}).click();
      await picker.getByRole("radio",{name:/Fixture bass/}).check();
      await picker.getByRole("button",{name:"添加轨道",exact:true}).click();
      await page.waitForFunction(() => window.calls.some(call=>call.payload?.command?.type === "tracks.add"));
      const track = await page.evaluate(() => window.calls.find(call=>call.payload?.command?.type === "tracks.add").payload.command.payload);
      assert.equal(track.instrument,"soundfont");
      assert.deepEqual(track.soundfont,{pack_id:"local."+"a".repeat(64),preset:33});
      assert.deepEqual(errors,[]);
      await page.close();
      continue;
    }
    if (process.env.REIDOM_RESTART_ONLY) {
      const gear = page.locator("#system-settings"), modal = page.locator("#system-settings-dialog");
      const restart = modal.locator("[data-restart]");
      await gear.click();
      await modal.locator('[data-settings-tab="general"]').click();
      await modal.locator("[data-prepare]").click();
      await restart.waitFor();
      if (width===1180 && process.env.REIDOM_VST3_CAPTURE)
        await modal.screenshot({path:process.env.REIDOM_VST3_CAPTURE+".restart.png"});
      await modal.locator("[data-later]").click();
      await modal.waitFor({state:"hidden"});
      await gear.click();
      await restart.click();
      await modal.getByText("请先关闭试奏室，再重启。").waitFor();
      assert.ok(await restart.evaluate(b => b === document.activeElement));
      const start = await page.evaluate(() => window.calls.length);
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => window.calls.filter(c=>c.command==="restart_update").length===2);
      assert.deepEqual(await page.evaluate(n=>window.calls.slice(n).filter(c=>
        c.command==="project_library" && c.payload.action==="save" ||
        ["engine_write_autosave","plugin:window|destroy","restart_update"].includes(c.command)).map(c=>c.command), start),
        ["project_library","engine_write_autosave","restart_update"]);
      assert.deepEqual(errors,[]);
      await page.close();
      continue;
    }
    if (process.env.REIDOM_SETTINGS_ONLY) {
      const gear = page.locator("#system-settings"), settings = page.getByRole("dialog",{name:"系统设置"});
      const models = settings.locator("#settings-provider-form"), save = models.getByRole("button",{name:"保存 AI 设置"});
      const endpoint = models.getByLabel("接口地址"), key = models.getByLabel("API Key"), name = models.getByLabel("服务商名称");
      await gear.click();
      await settings.waitFor();
      await name.waitFor();
      assert.equal(await name.inputValue(),"Studio provider");
      assert.equal(await key.inputValue(),"");
      assert.equal(await key.getAttribute("type"),"password");
      assert.ok(await save.isDisabled());
      if (process.env.REIDOM_SETTINGS_CAPTURE && width===1180) await settings.screenshot({path:process.env.REIDOM_SETTINGS_CAPTURE});
      await endpoint.fill("https://alternate.invalid/v1");
      assert.ok(await save.isDisabled(),"an old key is not carried over to a changed endpoint");
      await key.fill("fixture-key");
      await save.click();
      await settings.getByText("Fixture: provider rejected",{exact:true}).waitFor();
      assert.equal(await key.inputValue(),"fixture-key");
      await settings.getByRole("button",{name:"常规",exact:true}).click();
      await settings.getByRole("button",{name:"AI 模型",exact:true}).click();
      assert.equal(await endpoint.inputValue(),"https://alternate.invalid/v1");
      await save.click();
      await settings.getByText("AI 设置已保存",{exact:true}).waitFor();
      assert.equal(await key.inputValue(),"");
      await models.getByLabel("服务商",{exact:true}).selectOption("0");
      await name.fill("Additional provider");
      await endpoint.fill("https://other.invalid/v1");
      await key.fill("fixture-additional-key");
      await models.getByLabel("模型 ID").fill("fixture-additional-model");
      await save.click();
      await settings.getByText("AI 设置已保存",{exact:true}).waitFor();
      assert.equal(await key.inputValue(),"");
      assert.deepEqual(await page.evaluate(() => window.calls.filter(call => call.command === "ai_configure_providers")
        .map(call => JSON.parse(call.payload.input).providers.map(provider=>[provider.id,provider.enabled_models[0].model_id]))),
        [[[1,"fixture-model"]],[[1,"fixture-model"]],[[1,"fixture-model"],[2,"fixture-additional-model"]]]);
      await page.keyboard.press("Escape");
      await settings.waitFor({state:"hidden"});
      await page.waitForFunction(() => document.activeElement.id === "system-settings");
      await selectLanguage("en");
      await gear.click();
      await page.getByRole("dialog",{name:"Settings"}).getByRole("button",{name:"General",exact:true}).waitFor();
      assert.equal(await page.locator("#ui-language").inputValue(),"en");
      assert.deepEqual(errors,[]);
      await page.close();
      continue;
    }
    if (process.env.REIDOM_AGENT_ONLY) {
      const open = page.getByRole("button", { name:"接入智能体" });
      await open.click({position:{x:8,y:16}});
      const dialog = page.getByRole("dialog", { name:"接入智能体" });
      await dialog.getByText("复制提示词，发给你使用的 AI 工具，让它配置 Reidom。",{exact:true}).waitFor();
      await dialog.getByRole("button", { name:"重试" }).click();
      const prompt = dialog.locator("[data-prompt]");
      await prompt.waitFor();
      assert.match(await prompt.textContent(), /C:\/fixture\/integrations\/skills\/reidom/);
      assert.equal(await dialog.getByText("授权此作品").count(), 0);
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", { configurable:true, value:{
          writeText: text => { window.copiedPrompt = text; return Promise.resolve(); },
        } });
      });
      const copy = dialog.getByRole("button", { name:"复制安装提示词" });
      await copy.click();
      await dialog.getByText("已复制", { exact:true }).waitFor();
      assert.equal(await page.evaluate(() => window.copiedPrompt), await prompt.textContent());
      await page.evaluate(() => {
        navigator.clipboard.writeText = () => Promise.reject(new Error("fixture: blocked"));
      });
      await copy.click();
      await dialog.getByText("请按 Ctrl+C 复制").waitFor();
      assert.equal(await page.evaluate(() => window.getSelection().toString()), await prompt.textContent());
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
      if (process.env.REIDOM_AGENT_CAPTURE && width === 1180)
        await dialog.screenshot({ path:process.env.REIDOM_AGENT_CAPTURE });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state:"hidden" });
      await page.waitForFunction(() => document.activeElement.id === "connect-agent");
      await open.click({position:{x:56,y:16}});
      await prompt.waitFor();
      assert.equal(await prompt.textContent(),await page.evaluate(() => window.copiedPrompt));
      await dialog.getByRole("button",{name:"关闭",exact:true}).click();
      await dialog.waitFor({state:"hidden"});
      await selectLanguage("en");
      await page.getByRole("button",{name:"Connect agent"}).click();
      const english = page.getByRole("dialog",{name:"Connect agent"});
      const englishPrompt = english.locator("[data-prompt]");
      await englishPrompt.waitFor();
      await page.evaluate(() => { navigator.clipboard.writeText = async text => { window.copiedPrompt = text; }; });
      await english.getByRole("button",{name:"Copy setup prompt"}).click();
      await english.getByText("Copied",{exact:true}).waitFor();
      assert.match(await englishPrompt.textContent(), /^Follow the SKILL\.md.*\n\nSkill directory: C:\/fixture\//);
      assert.equal(await page.evaluate(() => window.copiedPrompt),await englishPrompt.textContent());
      assert.deepEqual(await page.evaluate(() => window.calls.filter(call=>call.command === "agent_setup").map(call=>call.payload.locale)),
        ["zh-CN","zh-CN","zh-CN","en"]);
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    const rows = page.locator(".arrangement-row");
    if (process.env.REIDOM_MANUAL_FLOW_ONLY) {
      const first = page.getByRole("button",{name:"添加第一条轨道"});
      const add = page.locator("#add-track");
      const edit = page.locator("#edit-mode");
      const picker = page.getByRole("dialog",{name:"添加轨道"});
      const closeRoll = page.locator("#close-editor");
      const roll = page.locator("#piano-roll");
      const quantize = page.locator("#roll-quantize");
      const changes = type => page.evaluate(type => window.calls.filter(call => call.payload?.command?.type === type)
        .map(call => call.payload.command.payload),type);
      await first.click();
      await picker.waitFor();
      await page.locator('#app-shell[data-edit-mode="manual"]').waitFor();
      await picker.getByRole("button",{name:"取消",exact:true}).click();
      await picker.waitFor({state:"hidden"});
      await page.waitForFunction(() => document.activeElement?.id === "empty-add-track");
      assert.equal((await changes("tracks.add")).length,0);
      await first.click();
      await picker.getByRole("button",{name:"添加轨道",exact:true}).click();
      await roll.waitFor();
      assert.equal((await changes("tracks.add"))[0].create_clip,true);
      assert.equal(await quantize.isDisabled(),true);
      await closeRoll.click();
      await add.waitFor();
      assert.ok((await add.boundingBox()).y>(await rows.first().boundingBox()).y);
      await add.click();
      await picker.getByRole("radio",{name:/指弹贝斯/}).check();
      await picker.getByRole("button",{name:"添加轨道",exact:true}).click();
      await rows.nth(1).waitFor();
      assert.equal((await changes("tracks.add"))[1].create_clip,false);
      assert.equal(await rows.nth(1).locator(".clip").count(),0);
      await page.waitForFunction(() => document.activeElement?.id === "add-track");
      const panel = await page.locator(".arrangement-panel").boundingBox();
      const grid = await page.locator("#arrangement-grid").boundingBox();
      await page.mouse.click(panel.x+48,grid.y+grid.height+14,{button:"right"});
      await page.getByRole("menuitem",{name:"新建轨道"}).waitFor();
      await page.keyboard.press("Escape");
      const lane = rows.nth(1).locator(".clip-lane");
      const beatWidth = await lane.evaluate(node => {
        const grid=node.closest(".arrangement-grid");
        grid.scrollLeft=512;
        return parseFloat(getComputedStyle(grid).getPropertyValue("--beat-width"));
      });
      const laneBox = await lane.boundingBox();
      await page.mouse.dblclick(laneBox.x+32*beatWidth+1,laneBox.y+38);
      const clip = lane.locator(".clip");
      await clip.waitFor();
      assert.equal((await changes("clips.create")).at(-1).start_beats,32);
      const addX = (await add.boundingBox()).x;
      const headX = (await rows.nth(1).locator(".arrangement-track-head").boundingBox()).x;
      assert.ok(addX>=headX && addX-headX<20,"add-track remains aligned with pinned track headers after scrolling");
      await clip.click();
      const editNotes = page.locator("#project-readout").getByRole("button",{name:"编辑音符"});
      await editNotes.waitFor();
      if (process.env.REIDOM_MANUAL_CAPTURE && width === 1180)
        await page.screenshot({path:process.env.REIDOM_MANUAL_CAPTURE});
      await editNotes.click();
      await roll.waitFor();
      assert.ok(await roll.evaluate(node => node === document.activeElement));
      const tools = page.locator(".lower-zone-tabs");
      const guides = tools.locator('[data-roll-menu="reference"] summary');
      const view = tools.locator('[data-roll-menu="view"] summary');
      await tools.getByText("新音符长度",{exact:true}).waitFor();
      assert.ok(await tools.getByText("双击网格写音符",{exact:true}).isVisible());
      assert.ok(await quantize.isHidden());
      assert.ok(await tools.locator("#note-operations").isHidden());
      assert.ok(await tools.locator("#roll-key, #roll-open-sound").evaluateAll(nodes => nodes.every(node => !node.getClientRects().length)));
      assert.ok(await tools.evaluate(node => node.scrollWidth <= node.clientWidth));
      if (process.env.REIDOM_ROLL_TOOLBAR_CAPTURE && width === 1180)
        await page.locator(".editor-panel").screenshot({path:process.env.REIDOM_ROLL_TOOLBAR_CAPTURE});
      await guides.press("Enter");
      const songKey = page.locator("#roll-key");
      await songKey.waitFor();
      assert.equal(await songKey.evaluate(node=>getComputedStyle(node).backgroundColor),"rgb(255, 255, 255)");
      await songKey.focus();
      await songKey.press("Alt+ArrowDown");
      await page.locator("#roll-key:open").waitFor({timeout:2000});
      await page.keyboard.press("Escape");
      await page.locator("#roll-key:focus:not(:open)").waitFor({timeout:2000});
      if (process.env.REIDOM_ROLL_TOOLBAR_CAPTURE && width === 1180)
        await tools.locator(".roll-tool-menu:visible").screenshot({path:process.env.REIDOM_ROLL_TOOLBAR_CAPTURE+".menu.png"});
      await page.locator("#roll-reference").click();
      assert.equal(await page.locator("#roll-reference").getAttribute("aria-pressed"),"true");
      await page.keyboard.press("Escape");
      await page.locator("#roll-reference").waitFor({state:"hidden"});
      assert.ok(await guides.evaluate(node=>node===document.activeElement));
      await view.click();
      const link = tools.locator("[data-view=link]");
      await link.click();
      assert.equal(await link.getAttribute("aria-pressed"),"true");
      const beforePan = await page.locator("#arrangement-grid").evaluate(node=>node.scrollLeft);
      const bounds = await roll.boundingBox();
      await page.mouse.move(bounds.x+380,bounds.y+50);
      await page.mouse.down({button:"middle"});
      await page.mouse.move(bounds.x+320,bounds.y+50,{steps:3});
      await page.mouse.up({button:"middle"});
      assert.equal(await page.locator("#arrangement-grid").evaluate(node=>node.scrollLeft),beforePan+60);
      await view.click();
      await page.getByRole("button",{name:"适配片段",exact:true}).click();
      assert.equal(await link.getAttribute("aria-pressed"),"false");
      await page.locator('[data-view="fit"]').waitFor({state:"hidden"});
      assert.ok(await view.evaluate(node=>node===document.activeElement));
      await page.locator("#roll-snap").click();
      await roll.dblclick({position:{x:(await roll.boundingBox()).width*.43,y:66}});
      await page.waitForFunction(() => !document.querySelector("#roll-quantize").disabled);
      const placed = (await changes("notes.add")).at(-1).start_beats;
      assert.ok(placed >= 32 && placed < 36 && Math.abs(placed*4-Math.round(placed*4))>.01);
      await quantize.waitFor();
      assert.equal(await quantize.textContent(),"对齐节拍");
      await tools.locator("#note-operations").waitFor();
      await view.click();
      await page.getByRole("button",{name:"适配片段",exact:true}).click();
      assert.ok(await quantize.isVisible(),"view commands preserve the note selection");
      if (process.env.REIDOM_ROLL_SELECTION_CAPTURE && width === 1180)
        await page.locator(".editor-panel").screenshot({path:process.env.REIDOM_ROLL_SELECTION_CAPTURE});
      await quantize.click();
      await page.waitForFunction(() => window.calls.some(call => call.payload?.command?.type === "notes.quantize"));
      assert.deepEqual((await changes("notes.quantize")).at(-1), {note_ids:["new-note-0"],grid_beats:.25});
      assert.equal(await page.evaluate(() => window.studioFixture.project.clips.at(-1).notes[0].start_beats),Math.round(placed*4)/4);
      await page.locator("#roll-grid-select").selectOption(String(1/3));
      assert.equal(await page.locator("#grid-select").inputValue(),"0.25","triplets in the roll must not change arrangement snapping");
      await page.locator("#roll-snap").click();
      await page.locator("#roll-note-length").selectOption("custom");
      const custom=page.getByRole("textbox",{name:"自定义时值（拍）"});
      await custom.fill("1/6");await custom.press("Enter");
      const rollWidth=(await roll.boundingBox()).width;
      await roll.dblclick({position:{x:rollWidth*.55,y:102}});
      await page.waitForFunction(()=>window.calls.filter(c=>c.payload?.command?.type==="notes.add").length===2);
      const triplet=(await changes("notes.add")).at(-1);
      assert.ok(Math.abs(triplet.start_beats*3-Math.round(triplet.start_beats*3))<1e-8);
      assert.ok(Math.abs(triplet.duration_beats-1/6)<1e-10);
      assert.ok(await tools.evaluate(node=>node.scrollWidth <= node.clientWidth));
      await closeRoll.click();
      await edit.click();
      await add.waitFor({state:"hidden"});
      await clip.click();
      await page.locator("#project-readout").getByRole("button",{name:"查看音符"}).click();
      await roll.waitFor();
      assert.ok(await quantize.isHidden());
      assert.equal(await page.evaluate(() => window.calls.filter(call => call.command === "engine_command_log").length),0,
        "note entry and quantization do not invoke the history IPC");
      await closeRoll.click();
      await page.locator("#edit-menu summary").click();
      await page.locator("#project-edit-history").click();
      const history = page.getByRole("dialog",{name:"编辑记录"});
      await history.getByText("量化音符").waitFor();
      await history.getByRole("button",{name:"关闭"}).click();
      await history.waitFor({state:"hidden"});
      const beforeClose = await page.evaluate(() => window.calls.length);
      await page.locator('[data-window="close"]').click();
      await page.waitForFunction(() => window.calls.some(call => call.command === "plugin:window|destroy"));
      const shutdown = await page.evaluate(from => window.calls.slice(from).filter(call =>
        call.command === "project_library" && call.payload.action === "save" ||
        ["engine_write_autosave","plugin:window|destroy"].includes(call.command)).map(call => call.command),beforeClose);
      assert.deepEqual(shutdown,["project_library","engine_write_autosave","plugin:window|destroy"]);
      assert.deepEqual(errors,[]);
      await page.close();
      continue;
    }
    await rows.nth(2).waitFor({ timeout:8000 }).catch(async error => {
      const calls = await page.evaluate(() => [...new Set(window.calls.map(call => call.command))]);
      throw new Error(`Studio fixture did not render: ${JSON.stringify({ calls, errors })}`, { cause:error });
    });
    if (process.env.REIDOM_AUDIO_OUTPUT_ONLY) {
      const openDevice = async () => {
        await page.locator("#system-settings").click();
        await page.locator('[data-settings-tab="devices"]').click();
        await page.locator("#audio-output-device").waitFor();
      };
      const output = page.locator("#audio-output-device");
      const rate = page.locator("#audio-sample-rate");
      const apply = page.locator('#device-settings-form button[type="submit"]');
      await openDevice();
      const monitor=page.locator("#record-monitor");
      await page.locator("#settings-devices summary").last().click();
      assert.ok(await monitor.isChecked());
      if(width===1180 && process.env.REIDOM_VST3_CAPTURE) await page.locator("#system-settings-dialog").screenshot({path:process.env.REIDOM_VST3_CAPTURE+".monitor.png"});
      await monitor.press("Space");
      await apply.click();
      await page.getByText("音频与 MIDI 设备已更新",{exact:true}).waitFor();
      await page.keyboard.press("Escape");
      await page.locator("#system-settings-dialog").waitFor({state:"hidden"});
      await openDevice();
      assert.equal(await monitor.isChecked(),false);
      assert.equal(await output.inputValue(),"");
      assert.equal(await output.locator("option:checked").textContent(),"跟随系统默认输出");
      assert.equal(await page.locator("#device-diagnostic").textContent(),"当前输出：Fixture headphones");
      assert.ok(await rate.isDisabled());
      await page.locator("#settings-devices summary").first().click();
      await output.selectOption("Fixture headphones");
      assert.ok(await rate.isEnabled());
      await output.selectOption("Fixture speakers");
      assert.ok(await rate.isDisabled());
      await apply.click();
      await page.getByText("音频与 MIDI 设备已更新",{exact:true}).waitFor();
      await page.keyboard.press("Escape");
      await page.locator("#system-settings-dialog").waitFor({state:"hidden"});
      await openDevice();
      assert.equal(await output.inputValue(),"Fixture speakers");
      await output.selectOption("");
      await apply.click();
      await page.getByText("音频与 MIDI 设备已更新",{exact:true}).waitFor();
      const changes = await page.evaluate(() => window.calls.filter(c => c.command==="engine_configure_devices").map(c=>c.payload));
      assert.deepEqual(changes.map(x=>[x.followSystemOutput,x.outputDevice,x.sampleRate,x.bufferSize]),
        [[false,"Fixture speakers",0,0],[true,"",0,0]]);
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    if (process.env.REIDOM_SCROLLBAR_ONLY) {
      const grid = page.locator("#arrangement-grid");
      const measure = () => grid.evaluate(node => {
        const last = node.querySelector(".arrangement-row:last-child");
        return {
          bottom: node.getBoundingClientRect().bottom,
          lastBottom: last.getBoundingClientRect().bottom,
          horizontal: node.scrollWidth > node.clientWidth,
          vertical: node.scrollHeight > node.clientHeight,
        };
      });
      const compact = await measure();
      assert.ok(compact.horizontal && !compact.vertical, JSON.stringify(compact));
      assert.ok(compact.bottom - compact.lastBottom <= 18 && height - compact.bottom > 50, JSON.stringify(compact));
      await grid.evaluate(node => { node.scrollLeft = 256; });
      await page.waitForFunction(() => document.querySelector("#timeline-viewport").scrollLeft ===
        document.querySelector("#arrangement-grid").scrollLeft && document.querySelector("#arrangement-grid").scrollLeft > 0);
      await page.evaluate(() => {
        const { project } = window.studioFixture;
        for (let index = 0; index < 16; index++) project.tracks.push({ ...project.tracks[0], track_id:"extra"+index });
        ++project.revision;
      });
      await rows.nth(18).waitFor();
      const overflow = await measure();
      assert.ok(overflow.horizontal && overflow.vertical && overflow.bottom <= height + 1, JSON.stringify(overflow));
      await grid.evaluate(node => { node.scrollTop = node.scrollHeight; });
      const scrolled = await measure();
      assert.ok(scrolled.bottom - scrolled.lastBottom >= -1 && scrolled.bottom - scrolled.lastBottom <= 18,
        JSON.stringify(scrolled));
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    if (process.env.REIDOM_IMPORT_PREVIEW_ONLY) {
      const file=page.locator("#project-file");
      await file.setInputFiles({name:"Test.reidom",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({
        schema:"reidom-project-file/v1",project:{schema:"reidom-project/v1",name:"导入测试工程"},
      }))});
      await page.getByText("「导入测试工程」已加入作品库，当前作品未切换").waitFor();
      assert.equal(await page.locator("#app-shell").getAttribute("data-edit-mode"),"ai");
      assert.equal(await page.locator(".project-current-name").textContent(),"音乐草稿验收");
      assert.ok(!(await page.evaluate(()=>window.calls)).some(c=>c.command==="project_library" && ["save","open"].includes(c.payload?.action)));
      await page.locator("#dock-library").click();
      const library=page.locator("#project-dock");
      await library.getByText("导入测试工程",{exact:true}).waitFor();
      const popup=page.waitForEvent("popup");
      await page.locator("#view-menu summary").click();
      await page.locator("#view-practice").click();
      const room=await popup;
      const dialog=room.getByRole("dialog",{name:"试奏室"});
      const listen=dialog.getByRole("button",{name:"听作品片段"});
      await listen.click();
      await room.waitForFunction(()=>window.practiceCalls.some(c=>c.command==="practice_excerpt"));
      const args=await room.evaluate(()=>window.practiceCalls.find(c=>c.command==="practice_excerpt").args);
      assert.deepEqual(args,{projectId:"fixture-music",revision:12,startBeats:0,endBeats:12});
      await dialog.getByRole("button",{name:"停止作品试听"}).waitFor();
      await listen.waitFor();
      assert.ok(!(await page.evaluate(()=>window.calls)).some(c=>c.payload?.command?.type==="transport.set_state"));
      assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
      await room.close(); await page.close(); continue;
    }
    if (process.env.REIDOM_RECORD_ONLY) {
      const popup=page.waitForEvent("popup");
      await page.locator("#view-menu summary").click();
      await page.locator("#view-practice").click();
      const room=await popup;
      const dialog=room.getByRole("dialog",{name:"试奏室"});
      const rec=dialog.locator("[data-record]");
      const saved=()=>room.evaluate(()=>JSON.parse(localStorage.getItem("reidom.practice.draft.v1:fixture-music")));
      await rec.click();
      await room.keyboard.down("a");
      await room.keyboard.down("d");
      await room.waitForTimeout(150);
      await room.keyboard.up("a");
      await room.keyboard.press("Space");
      await room.keyboard.up("d");
      const notes=(await saved()).notes;
      assert.deepEqual(notes.map(n=>n.pitch),[60,64]);
      assert.equal(notes[0].start_beats,0);
      assert.ok(notes.every(n=>n.duration_beats>0.08));
      await room.keyboard.press("Control+z");
      assert.equal((await saved()).notes.length,0);
      await room.evaluate(()=>{
        const bridge=window.__TAURI_INTERNALS__, original=bridge.invoke;
        bridge.invoke=async (command,args)=>{
          if (command!=="practice_audio") return original(command,args);
          if (args.action==="midi_inputs") return {inputs:window.unplugged ? [] : ["BLE test"]};
          if (window.unplugged && args.action==="midi_start") return {now:1000,events:[{id:9,time:1000,pitch:71,velocity:85}]};
          if (window.unplugged && args.action==="midi_end") return {now:1010,events:[]};
          if (args.action==="midi_start") return {now:1000,events:[]};
          if (args.action==="midi_read") return {now:1100,events:[]};
          if (args.action==="midi_end") return {now:1400,events:[
            {id:5,time:1100,pitch:69,velocity:105},{id:5,time:1300,pitch:69,velocity:0}]};
          return original(command,args);
        };
      });
      await dialog.locator("[data-midi]").click();
      await rec.click();
      await room.waitForTimeout(100);
      await rec.click();
      await dialog.locator('[data-record][aria-pressed="false"]').waitFor();
      await dialog.locator("[data-midi]").click();
      const midi=(await saved()).notes;
      assert.ok(Math.abs(midi[0].duration_beats-.4)<1e-6);
      assert.deepEqual(midi.map(n=>[n.pitch,n.velocity]),[[69,105]]);
      assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
      if (process.env.REIDOM_RECORD_CAPTURE && width===1180)
        await dialog.screenshot({path:process.env.REIDOM_RECORD_CAPTURE});
      await dialog.getByRole("button",{name:"播放",exact:true}).click();
      await room.waitForFunction(()=>window.practiceCalls.some(c=>c.args?.action==="notes" && c.args.input.notes.some(n=>n.pitch===69)));
      await dialog.getByRole("button",{name:"暂停",exact:true}).click();
      await dialog.locator("[data-rewind]").click();
      await rec.click();
      await room.keyboard.down("s");
      await room.evaluate(()=>window.dispatchEvent(new Event("blur")));
      await room.keyboard.up("s");
      assert.equal((await saved()).notes.length,2);
      await dialog.locator("[data-bars]").selectOption("1");
      await dialog.locator("[data-audition-tempo]").fill("300");
      await rec.click();
      await room.keyboard.down("f");
      await dialog.locator('[data-record][aria-pressed="false"]').waitFor({timeout:3000});
      await room.keyboard.up("f");
      const sustained=(await saved()).notes.find(n=>n.pitch===65);
      assert.equal(sustained.start_beats,0);
      assert.equal(sustained.duration_beats,4);
      await dialog.locator("[data-midi]").click();
      await room.evaluate(()=>{window.unplugged=true;});
      await rec.click();
      await dialog.locator('[data-midi][aria-pressed="false"]').waitFor({timeout:3000});
      assert.ok((await saved()).notes.some(n=>n.pitch===71 && n.duration_beats>0));
      assert.deepEqual(errors,[]);
      await room.close(); await page.close(); continue;
    }
    if (process.env.REIDOM_DRAFT_COPY_ONLY) {
      await checkDraftCopy();
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    if (process.env.REIDOM_DOCK_ONLY) {
      const assistant = page.locator("#copilot-pane");
      const rail = page.locator("#workspace-rail");
      const library = page.locator("#project-dock");
      const center = page.locator("#center-workspace");
      const composer = assistant.locator("textarea").last();
      await composer.fill("Draft stays here");
      const bounds = async () => Promise.all([center.boundingBox(),assistant.boundingBox(),rail.boundingBox()]);
      const [work, chat, nav] = await bounds();
      assert.ok(work.x + work.width <= chat.x + 1 && chat.x + chat.width <= nav.x + 1);
      assert.ok(nav.x + nav.width <= width + 1);
      const mounted = await assistant.locator('#conversation [part="shell"]').elementHandle();
      await rail.getByRole("button",{name:"作品库"}).click();
      await assistant.waitFor({state:"hidden"});
      const search = library.getByRole("searchbox");
      await library.getByText("Before",{exact:true}).waitFor();
      await search.fill("After");
      await page.evaluate(() => { window.studioFixture.libraryName="After"; ++window.studioFixture.generation; });
      await library.getByText("After",{exact:true}).waitFor();
      assert.equal(await search.inputValue(),"After");
      assert.ok(await search.evaluate(node => node === document.activeElement));
      if (process.env.REIDOM_DOCK_CAPTURE && width===1440)
        await page.screenshot({path:process.env.REIDOM_DOCK_CAPTURE});
      await search.press("Escape");
      await library.waitFor({state:"hidden"});
      assert.ok(await rail.getByRole("button",{name:"作品库"}).evaluate(node => node === document.activeElement));
      const expanded = await center.boundingBox();
      const geometry = await page.locator("#app-shell").evaluate(node=>({
        columns:getComputedStyle(node).gridTemplateColumns,
        dockWidth:getComputedStyle(node).getPropertyValue("--dock-width"),
        className:node.className,
      }));
      assert.ok(expanded.width > work.width + 250, JSON.stringify({work,chat,nav,expanded,geometry}));
      await rail.getByRole("button",{name:"助手"}).click();
      assert.equal(await composer.inputValue(),"Draft stays here");
      assert.ok(await page.evaluate(node => node===document.querySelector('#conversation [part="shell"]'), mounted));
      await rail.getByRole("button",{name:"助手"}).click();
      await assistant.waitFor({state:"hidden"});
      await page.locator(".project-switcher").click();
      await search.waitFor();
      await page.locator(".track-identity").first().click({button:"right"});
      assert.equal(await page.locator(".arrangement-context-menu").count(),0);
      await rail.getByRole("button",{name:"助手"}).click();
      await assistant.waitFor();
      assert.match(await composer.inputValue(),/Draft stays here/);
      await selectLanguage("en");
      await rail.getByRole("button",{name:"Project library"}).click();
      await library.getByRole("searchbox",{name:"Search projects"}).waitFor();
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    if (process.env.REIDOM_CHROME_ONLY) {
      const deck = page.getByRole("button",{name:"接入智能体"});
      const cards = deck.locator(".agent-card");
      const gear = page.locator("#system-settings");
      const pose = () => cards.evaluateAll(nodes => nodes.map(node => {
        const {a,b,e} = new DOMMatrixReadOnly(getComputedStyle(node).transform);
        const box = node.getBoundingClientRect();
        const icon = node.querySelector("img"), iconBox = icon.getBoundingClientRect();
        return { x:box.x + box.width/2, offset:e, angle:Math.atan2(b,a)*180/Math.PI,
          size:node.offsetWidth, height:node.offsetHeight, border:getComputedStyle(node).borderTopWidth,
          iconSize:icon.offsetWidth, iconHeight:icon.offsetHeight,
          iconOffsetX:iconBox.x + iconBox.width/2 - (box.x + box.width/2),
          iconOffsetY:iconBox.y + iconBox.height/2 - (box.y + box.height/2) };
      }));
      const near = (actual, expected) => assert.ok(Math.abs(actual-expected)<0.05, `${actual} ≠ ${expected}`);
      const checkFan = (left, center, right, spread, tilt) => {
        for (const card of [left,center,right]) {
          assert.deepEqual([card.size,card.height,card.border,card.iconSize,card.iconHeight],[20,20,"0px",14,14]);
          near(card.iconOffsetX,0); near(card.iconOffsetY,0);
        }
        near(left.x,center.x-spread); near(right.x,center.x+spread);
        near(center.offset,0); near(center.angle,0);
        near(left.angle,-tilt); near(right.angle,tilt);
      };
      const before = await pose();
      const gearStart = await gear.boundingBox();
      checkFan(...before,13,21);
      assert.equal(await deck.locator("button, [tabindex]").count(),0);
      assert.equal((await deck.boundingBox()).width,64);
      await page.waitForFunction(() => [...document.querySelectorAll(".agent-deck img")].every(image=>image.complete&&image.naturalWidth>0));
      if (process.env.REIDOM_CHROME_FAN_CAPTURE && width===1180)
        await page.locator(".menu-bar").screenshot({path:process.env.REIDOM_CHROME_FAN_CAPTURE});
      const waitForSpread = spread => page.waitForFunction(expected => {
        const card = document.querySelector(".agent-card");
        const {e} = new DOMMatrixReadOnly(getComputedStyle(card).transform);
        return Math.abs(e+expected)<0.01;
      },spread);
      await deck.hover();
      await waitForSpread(18);
      const expanded = await pose();
      checkFan(...expanded,18,24);
      near(before[1].x,expanded[1].x);
      assert.deepEqual(await gear.boundingBox(),gearStart);
      assert.ok(await cards.evaluateAll(nodes => nodes.every(node => {
        const box = node.getBoundingClientRect();
        return document.elementFromPoint(box.x+box.width/2,box.y+box.height/2) === node.parentElement;
      })));
      assert.equal(await page.locator(".menu-bar #edit-mode, .menu-bar #toggle-copilot").count(),0);
      assert.ok(await page.locator("#project-heading #edit-mode").isVisible());
      await page.mouse.move(25,height-32);
      await waitForSpread(13);
      checkFan(...await pose(),13,21);
      await page.emulateMedia({reducedMotion:"reduce"});
      await page.locator("#help-menu > summary").focus();
      await page.keyboard.press("Tab");
      assert.ok(await page.locator(".studio-language").evaluate(node => node.contains(document.activeElement)));
      await page.keyboard.press("Tab");
      assert.ok(await deck.evaluate(node => node === document.activeElement));
      checkFan(...await pose(),18,24);
      assert.ok(await cards.first().evaluate(node=>parseFloat(getComputedStyle(node).transitionDuration)<=0.00001));
      await deck.press("Enter");
      await page.getByRole("dialog",{name:"接入智能体"}).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog",{name:"接入智能体"}).waitFor({state:"hidden"});
      await selectLanguage("en");
      await page.getByRole("button",{name:"Manual edit",exact:true}).waitFor();
      assert.deepEqual(await page.locator(".menu-items summary").allTextContents(),["File","Edit","View","Configuration","Help"]);
      assert.deepEqual(await page.locator("#project-readout dt").allTextContents(),["Tracks","Clips","Sections"]);
      const close = page.getByRole("button",{name:"Close",exact:true}).first();
      const rect = await page.locator('[data-window="close"]').boundingBox();
      assert.ok(rect && rect.x + rect.width <= width + 1);
      assert.ok(await page.locator(".title-drag").evaluate(el=>el.getBoundingClientRect().width >= 32));
      await page.locator(".project-switcher").click();
      const search = page.getByRole("searchbox",{name:"Search projects"});
      await search.fill("After");
      await page.evaluate(() => { window.studioFixture.libraryName="After"; ++window.studioFixture.generation; });
      await page.locator(".project-library-item strong").getByText("After",{exact:true}).waitFor();
      assert.equal(await search.inputValue(),"After");
      assert.ok(await search.evaluate(el=>el===document.activeElement));
      await page.keyboard.press("Escape");
      await page.evaluate(() => { window.studioFixture.project.name="Live MCP"; ++window.studioFixture.project.revision; });
      await page.waitForFunction(()=>document.querySelector(".project-current-name")?.textContent==="Live MCP");
      await page.locator('[data-window="min"]').click();
      await page.locator('[data-window="max"]').click();
      await close.click();
      assert.ok(await page.evaluate(()=>["minimize","toggle_maximize","close"].every(k=>window.calls.some(c=>c.command==="plugin:window|"+k))));
      if (process.env.REIDOM_CHROME_CAPTURE && width===1180) {
        await page.locator("#connect-agent").hover();
        assert.notEqual(await close.evaluate(node => getComputedStyle(node).color), "rgb(255, 255, 255)");
        await page.screenshot({path:process.env.REIDOM_CHROME_CAPTURE,animations:"disabled"});
      }
      await page.reload();
      await page.getByRole("button",{name:"Manual edit",exact:true}).waitFor();
      await selectLanguage("zh-CN");
      await page.getByRole("button",{name:"手动编辑",exact:true}).waitFor();
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    if (process.env.REIDOM_CHORD_ONLY) {
      await page.locator("#edit-mode").click();
      await page.locator('#app-shell[data-edit-mode="manual"]').waitFor();
      await rows.first().locator(".clip").press("Enter");
      const roll = page.locator("#piano-roll");
      const chord = page.locator("#roll-chord");
      await roll.waitFor();
      assert.ok(await chord.isHidden());
      await roll.press("Control+a");
      await chord.waitFor();
      assert.equal(await page.locator("#roll-selection").textContent(), "已选 4 个音符");
      const expected = process.env.REIDOM_CHORD_ONLY === "broken" ? "分解候选：B♭m7 或 C♯6" :
        process.env.REIDOM_CHORD_ONLY === "unmatched" ? "未识别和弦" : "A 大三和弦";
      assert.equal(await chord.textContent(), expected);
      assert.ok(await chord.evaluate(el => el.scrollWidth <= el.clientWidth), "chord label is fully legible");
      if (process.env.REIDOM_ROLL_CAPTURE && width === 1180)
        await page.locator(".editor-panel").screenshot({ path:process.env.REIDOM_ROLL_CAPTURE });
      await roll.press("Escape");
      await chord.waitFor({ state:"hidden" });
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    if (process.env.REIDOM_SEEK_ONLY) {
      await checkPlayheadDrags();
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    if (process.env.REIDOM_VST3_UI_ONLY) {
      if (width===1180) await page.emulateMedia({reducedMotion:"reduce"});
      page.setDefaultTimeout(5000);
      const panel=page.locator("#track-effects-panel");
      await page.locator("#edit-mode").click();
      await page.locator('#app-shell[data-edit-mode="manual"]').waitFor();
      const identity=rows.first().locator(".track-identity");
      const dots=rows.locator(".track-record");
      await dots.first().press("Enter");
      await rows.first().locator('.track-record[aria-pressed="true"]').waitFor();
      assert.equal(await dots.first().evaluate(b=>getComputedStyle(b,"::before").animationName),width===1180?"none":"record-pulse");
      if(process.env.REIDOM_VST3_CAPTURE) await rows.first().locator("header").screenshot({path:process.env.REIDOM_VST3_CAPTURE+".record.png"});
      const ruler=await page.locator("#timeline-viewport").boundingBox();
      await page.mouse.move(ruler.x+16,ruler.y+12);
      await page.mouse.down();
      await page.mouse.move(ruler.x+72,ruler.y+12,{steps:6});
      await page.mouse.up();
      await page.waitForFunction(()=>window.calls.some(call=>call.payload?.command?.payload?.position_beats===2.25));
      await page.waitForTimeout(180);
      assert.equal(await dots.first().getAttribute("aria-pressed"),"true");
      await dots.nth(1).click();
      await rows.nth(1).locator('.track-record[aria-pressed="true"]').waitFor();
      assert.equal(await rows.locator('.track-record[aria-pressed="true"]').count(),1);
      await dots.nth(1).click();
      await rows.locator('.track-record[aria-pressed="true"]').waitFor({state:"hidden"});
      assert.equal(await page.locator(".track-more").count(),0);
      await identity.press("Shift+F10");
      const menu=page.locator(".arrangement-context-menu");
      await menu.waitFor();
      assert.deepEqual(await menu.locator("button").allTextContents(),["删除轨道"]);
      await page.keyboard.press("Escape");
      await menu.waitFor({state:"detached"});
      await rows.first().locator(".clip").click({button:"right"});
      await menu.waitFor();
      assert.ok((await menu.textContent()).includes("复制"));
      await page.keyboard.press("Escape");
      await rows.first().getByRole("button",{name:"打开轨道声音：贝斯"}).click();
      await panel.waitFor();
      const tab=name=>panel.locator(".mix-tabs").getByRole("button",{name,exact:true});
      assert.deepEqual(await panel.locator(".mix-tabs button").allTextContents(),["混音","效果器"]);
      const sourceButton=panel.locator(".mix-instrument");
      await sourceButton.locator(".mix-icon").click();
      await page.locator("dialog.sound-picker").waitFor();
      await page.keyboard.press("Escape");
      await page.locator("dialog.sound-picker").waitFor({state:"detached"});
      await page.waitForFunction(()=>document.activeElement?.classList.contains("mix-instrument"));
      const knob=panel.getByRole("slider",{name:"声像",exact:true});
      const box=await knob.boundingBox();
      await page.mouse.move(box.x+35,box.y+35);
      await page.mouse.down();
      await page.mouse.move(box.x+35,box.y+15,{steps:4});
      await page.mouse.up();
      assert.equal(await knob.inputValue(),"0.2");
      await knob.hover();
      await page.mouse.wheel(0,-100);
      await page.waitForFunction(()=>document.querySelectorAll(".dial-face input")[1].value==="0.21");
      await knob.dblclick();
      assert.equal(await knob.inputValue(),"0");
      await panel.locator(".dial-readout").last().click();
      const pan=panel.getByLabel("声像百分比");
      await pan.fill("-25");
      await pan.press("Enter");
      assert.equal(await knob.inputValue(),"-0.25");
      await panel.locator(".mix-add").click();
      const fx = panel.locator(".mix-effect").first();
      const before = await fx.locator("button.mix-switch").getAttribute("aria-pressed");
      await fx.locator("summary").press("Enter");
      await fx.locator(".mix-effect-settings").waitFor();
      assert.equal(await fx.locator("button.mix-switch").getAttribute("aria-pressed"),before);
      await fx.locator("summary").press("Enter");
      await fx.locator("button.mix-switch").click();
      await panel.locator(".mix-effect").last().locator(".mix-switch").click();
      await tab("混音").click();
      assert.equal(await panel.locator(".mix-device:visible").count(),2);
      await panel.locator(".track-effects-body").evaluate(el=>el.scrollTop=0);
      if (process.env.REIDOM_VST3_CAPTURE) await panel.screenshot({path:process.env.REIDOM_VST3_CAPTURE+"."+width+".png",animations:"disabled"});
      await panel.getByRole("button",{name:"添加乐器…",exact:true}).click();
      const chooser=page.getByRole("dialog",{name:"选择 VST3 乐器"});
      await chooser.getByRole("button",{name:"选择插件文件"}).click();
      await chooser.getByRole("combobox").waitFor();
      assert.equal(await chooser.locator("option").allTextContents().then(x=>x.join()),"Fixture Synth");
      await chooser.getByRole("button",{name:"连接",exact:true}).click();
      await chooser.waitFor({state:"hidden"});
      await panel.getByText("Fixture Synth",{exact:true}).waitFor();
      const manage = panel.locator(".vst3-instrument-source summary");
      const remove = panel.getByRole("button",{name:"移除",exact:true});
      assert.equal(await remove.isVisible(),false);
      await manage.press("Enter");
      await remove.waitFor();
      await manage.press("Enter");
      await panel.locator(".track-effects-body").evaluate(el=>el.scrollTop=0);
      await panel.getByRole("button",{name:"使用备用音源",exact:true}).click();
      await panel.getByRole("button",{name:"启用插件",exact:true}).waitFor();
      if (process.env.REIDOM_VST3_CAPTURE && width===1180)
        await panel.screenshot({path:process.env.REIDOM_VST3_CAPTURE});
      await panel.locator(".mix-device").first().click();
      await fx.locator(".mix-effect-settings").waitFor();
      assert.ok(await panel.getByRole("button",{name:"添加效果器…",exact:true}).isVisible());
      if(width===1180 && process.env.REIDOM_VST3_CAPTURE) await panel.screenshot({path:process.env.REIDOM_VST3_CAPTURE+".fx.png",animations:"disabled"});
      assert.deepEqual(errors,[]);
      await page.close();
      continue;
    }
    if (process.env.REIDOM_RANGE_ONLY) {
      const roll = page.locator("#piano-roll"), warning = page.locator("#roll-range-warning");
      const play = page.locator('[data-transport="play"]');
      const clips = rows.first().locator(".clip");
      await clips.nth(0).press("Enter");
      await roll.waitFor();
      assert.equal(await warning.textContent(),"3 个音不发声 · G3–C7");
      assert.ok(await warning.isVisible());
      assert.equal(await roll.evaluate(canvas => {
        const {width,height} = canvas;
        const {data} = canvas.getContext("2d").getImageData(0,0,width,height);
        let bands = 0, previous = false;
        for (let y=0;y<height;y++) {
          let found = false;
          for (let i=y*width*4;i<(y+1)*width*4;i+=4)
            if (data[i]===183 && data[i+1]===138 && data[i+2]===104) { found=true; break; }
          if (found && !previous) bands++;
          previous=found;
        }
        return bands;
      }),3,"opening the clip fits all three silent notes in the actual viewport");
      if (process.env.REIDOM_ROLL_CAPTURE && width === 1180)
        await page.locator(".editor-panel").screenshot({path:process.env.REIDOM_ROLL_CAPTURE});
      await clips.nth(1).press("Enter");
      assert.equal(await warning.textContent(),"采样音域 G3–C7");
      await play.click();
      await page.waitForFunction(()=>document.querySelector('[data-transport="play"]').getAttribute("aria-pressed")==="true");
      const icon = await play.locator("svg").elementHandle();
      await page.waitForFunction(()=>window.calls.filter(x=>x.command==="engine_transport_state").length>=3);
      assert.ok(await icon.evaluate(el=>el.isConnected),"playhead polling must not replace the pause icon");
      await play.click();
      await page.waitForFunction(()=>document.querySelector('[data-transport="play"]').getAttribute("aria-pressed")==="false");
      assert.deepEqual(await page.evaluate(()=>window.calls.filter(c=>c.payload?.command?.type==="transport.set_state")
        .map(c=>c.payload.command.payload.playing)),[true,false]);
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    if (process.env.REIDOM_ROLL_ONLY) {
      await checkRoll();
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    if (process.env.REIDOM_READOUT_ONLY) {
      await checkReadout();
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    const projectMenu = page.locator("#help-menu summary");
    const switcher = await page.locator(".project-switcher").boundingBox();
    const header = await page.locator(".menu-bar").boundingBox();
    assert.ok(switcher.y >= header.y + header.height);
    await rows.nth(1).getByRole("button", { name:"打开轨道声音：鼓组" }).click();
    const inspector = page.locator("#track-effects-panel");
    const trackName = inspector.getByLabel("轨道名称");
    assert.equal(await trackName.inputValue(), "鼓组");
    assert.ok(await trackName.isDisabled());
    assert.equal(await trackName.evaluate(el=>getComputedStyle(el).backgroundColor),"rgb(250, 251, 250)");
    assert.equal(await page.locator("#bar-readout").evaluate(el=>getComputedStyle(el).color),"rgb(32, 39, 36)");
    const firstLane = await page.locator(".clip-lane").first().boundingBox();
    const ruler = await page.locator("#timeline-viewport").boundingBox();
    assert.ok(Math.abs(firstLane.x-ruler.x) <= 1);
    assert.ok(await inspector.evaluate(el=>el.scrollWidth <= el.clientWidth));
    if (process.env.REIDOM_DESK_CAPTURE && width === 1920)
      await page.screenshot({ path:process.env.REIDOM_DESK_CAPTURE });
    await inspector.locator(".mix-add").click();
    await inspector.locator(".mix-effect summary").first().click();
    await inspector.locator("details[open] select").first().waitFor();
    await inspector.locator("[data-close-track-effects]").click();
    await page.locator("#edit-mode").click();
    await page.locator('#app-shell[data-edit-mode="manual"]').waitFor();
    assert.ok(await page.locator(".control-bar").evaluate(el=>el.scrollWidth <= el.clientWidth+1));
    await page.locator("#edit-mode").click();
    await page.locator('#app-shell[data-edit-mode="ai"]').waitFor();
    await projectMenu.click();
    await page.locator("#help-menu .chrome-menu:popover-open").waitFor();
    await page.locator("#shortcut-reference").click();
    const shortcuts = page.getByRole("dialog", { name:"快捷键" });
    await shortcuts.waitFor();
    assert.equal(await page.locator(".chrome-menu:popover-open").count(), 0);
    await page.keyboard.press("Escape");
    await page.locator("dialog.editor-reference").waitFor({ state:"detached" });
    assert.ok(await projectMenu.evaluate(node => node === document.activeElement));

    await page.locator(".project-switcher").click();
    const library = page.locator("#project-dock");
    await library.getByText("项目 39", { exact:true }).waitFor({ state:"attached" });
    assert.ok(await library.evaluate(node => node.getBoundingClientRect().bottom <= innerHeight));
    await page.keyboard.press("Escape");
    await library.waitFor({ state:"hidden" });

    await page.locator("#master-output summary").click();
    await page.locator(".master-output-controls:popover-open").waitFor();
    await page.locator(".project-switcher").click();
    assert.equal(await page.locator(".master-output-controls:popover-open").count(), 0);
    await page.keyboard.press("Escape");
    await library.waitFor({ state:"hidden" });
    await page.locator("#dock-assistant").click();

    await page.locator("#conversation [data-tone=model]").click();
    await page.getByRole("button", { name:"管理厂商" }).click();
    await page.locator("#conversation .provider-panel").getByRole("button", { name:"添加厂商" }).click();
    assert.equal(await page.locator("#orbit-conversation-svelte-styles").count(), 1);
    assert.equal(await page.locator("agent-runtime-conversation").count(), 0);
    assert.equal(await page.locator("html").evaluate(node => getComputedStyle(node).colorScheme), "light");
    const provider = page.locator("#conversation .orbit-provider-modal:popover-open");
    await provider.waitFor();
    assert.ok(await provider.evaluate(node =>
      node.getBoundingClientRect().width > node.closest("#conversation").clientWidth));
    await page.keyboard.press("Escape");
    await provider.waitFor({ state:"detached" });

    await page.locator("#conversation [data-tone=history]").click();
    const history = page.locator('#conversation [part="history-panel"]');
    await history.getByText("上一版草稿").waitFor();
    assert.equal(await history.evaluate(node => getComputedStyle(node).backgroundColor), "rgb(255, 255, 255)");
    const historyRows = history.locator(".history-item");
    assert.equal(await historyRows.nth(0).evaluate(node => getComputedStyle(node).backgroundColor), "rgb(228, 240, 231)");
    await historyRows.nth(1).hover();
    await page.waitForFunction(node => getComputedStyle(node).backgroundColor === "rgb(237, 240, 239)",
      await historyRows.nth(1).elementHandle());
    if (process.env.REIDOM_HISTORY_TEST_CAPTURE && width === 1440)
      await page.screenshot({ path:process.env.REIDOM_HISTORY_TEST_CAPTURE });
    await page.locator("#conversation [data-tone=history]").click();
    await history.waitFor({ state:"detached" });
    const track = index => rows.nth(index).locator(".track-identity");
    await track(0).click({button:"right"});
    assert.equal(await page.locator(".arrangement-context-menu").count(),0);

    const plus = page.locator("#conversation [data-composer-add]");
    // Clip the sidebar to the trigger's strip. The menu still has to be
    // clickable outside that ancestor's painted region.
    const triggerBox = await plus.boundingBox();
    const dock = page.locator(".right-zone");
    const dockBox = await dock.boundingBox();
    await dock.evaluate((node, [left,right]) => { node.style.clipPath = `inset(0 ${right}px 0 ${left}px)`; },
      [Math.max(0,triggerBox.x - dockBox.x - 2), Math.max(0,dockBox.x + dockBox.width - triggerBox.x - triggerBox.width - 2)]);
    await plus.click();
    const draw = page.getByRole("button", { name:"绘制音乐草稿…" });
    await page.locator("#conversation .composer-menu:popover-open").waitFor();
    const drawBox = await draw.boundingBox();
    const farRight = drawBox.x + drawBox.width - 8;
    const outside = farRight > triggerBox.x + triggerBox.width + 2 ? drawBox.width - 8 : 8;
    assert.ok(drawBox.x + outside < triggerBox.x - 2 || drawBox.x + outside > triggerBox.x + triggerBox.width + 2);
    const popup = page.waitForEvent("popup");
    await draw.click({ position:{ x:outside, y:10 } });
    const room = await popup;
    await dock.evaluate(node => node.style.removeProperty("clip-path"));
    let draft = room.getByRole("dialog", { name:"试奏室" });
    await draft.waitFor();
    assert.equal(await page.locator(".anchored-overlay:popover-open").count(), 0);
    let canvas = draft.locator("canvas");
    await canvas.press("Enter");
    await canvas.press("ArrowUp");
    await canvas.press("Enter");
    await draft.getByText("音高 / 和弦", { exact:true }).click();
    let canvasBox = await canvas.boundingBox();
    await room.mouse.click(canvasBox.x + 151, canvasBox.y + 90);
    await draft.getByRole("button", { name:"播放",exact:true }).click();
    await draft.getByRole("button", { name:"暂停",exact:true }).waitFor();
    if (process.env.MUSIC_TEST_CAPTURE && width === 1440) await page.screenshot({ path:process.env.MUSIC_TEST_CAPTURE });
    await draft.getByRole("button", { name:"暂停",exact:true }).click();
    await draft.getByRole("button", { name:"引用到对话" }).click();
    assert.equal(await page.locator(".music-chip").count(), 1);

    await page.locator(".music-chip").last().locator("button").first().click();
    draft=page.getByRole("dialog",{name:"音乐草稿"}); canvas=draft.locator("canvas");
    await draft.getByRole("button", { name:"节奏网格" }).click();
    canvasBox = await canvas.boundingBox();
    await page.keyboard.down("Shift");
    await page.mouse.click(canvasBox.x + 97, canvasBox.y + 68);
    await page.keyboard.up("Shift");
    await draft.getByRole("button", { name:"引用到对话" }).click();
    assert.equal(await page.locator(".music-chip").count(), 1);

    const field = page.locator("#conversation textarea");
    await field.fill((await field.inputValue()) + "\n只在间奏使用，和弦你来配。");
    await field.press("Enter");
    await page.waitForFunction(() => window.calls.some(call => call.command === "ai_send_message"));
    const calls = await page.evaluate(() => window.calls);
    const content = calls.find(call => call.command === "ai_send_message").payload.args.content;
    const materials = JSON.parse(content.split("```json\n")[1].split("\n```")[0]).materials;
    assert.ok(materials[0].notes.length >= 2);
    assert.equal(materials[0].hits[0].velocity, 115);
    assert.deepEqual(materials[0].preserve, { rhythm: true, pitch: true });
    assert.ok(!calls.some(call => ["engine_apply_command", "engine_audition"].includes(call.command)));
    await page.locator(".music-chip").first().waitFor({ state:"detached" });
    await checkReadout();
    await checkRoll();
    assert.deepEqual(errors, []);
    await page.close();

    async function checkPlayheadDrags() {
      const sent = () => page.evaluate(() => window.calls.filter(call =>
        call.command==="engine_apply_command" && call.payload.command.type==="transport.set_state")
        .map(call=>call.payload.command.payload.position_beats));
      const timeline = await page.locator("#timeline-viewport").boundingBox();
      await page.mouse.move(timeline.x+16,timeline.y+12);
      await page.mouse.down();
      await page.mouse.move(timeline.x+72,timeline.y+timeline.height+35,{steps:6});
      assert.equal(await page.locator("#bar-readout").textContent(),"001.3.2");
      assert.equal((await sent()).length,0,"main drag must be local until release");
      await page.mouse.up();
      await page.waitForFunction(() => window.calls.some(call=>call.payload?.command?.payload?.position_beats===2.25));
      assert.deepEqual(await sent(),[2.25]);

      await rows.first().locator(".clip").press("Enter");
      const roll = page.locator("#piano-roll");
      await roll.waitFor();
      await page.waitForFunction(() => document.querySelector("#piano-roll").width !== 1280);
      const box=await roll.boundingBox();
      await page.mouse.move(box.x+90,box.y+12);
      await page.mouse.down();
      await page.mouse.move(box.x+76+3*(box.width-92)/4.56,box.y+52,{steps:6});
      assert.ok(await page.locator("#roll-playhead").isVisible());
      assert.deepEqual(await sent(),[2.25],"roll drag must not flood the native engine either");
      await page.mouse.up();
      await page.waitForFunction(() => window.calls.filter(call=>call.payload?.command?.type==="transport.set_state").length===2);
      assert.ok(Math.abs((await sent()).at(-1)-3)<.01);

      await page.locator("#conversation [data-composer-add]").click();
      const popup=page.waitForEvent("popup");
      await page.getByRole("button",{name:"绘制音乐草稿…"}).click();
      const room=await popup, draft=room.getByRole("dialog",{name:"试奏室"});
      const canvas = draft.locator("canvas");
      await canvas.press("Enter");
      const pad=await canvas.boundingBox();
      const {y:top}=await draft.locator(".music-score").boundingBox();
      const at = async x => Math.abs((await draft.locator(".music-draft-playhead").boundingBox()).x-pad.x-x)<=1;
      await room.mouse.move(pad.x+90,top+15);
      await room.mouse.down();
      await room.mouse.move(pad.x+240,top+54,{steps:6});
      assert.ok(await at(240),"the preview head follows the pointer outside the ruler");
      await room.mouse.up();
      assert.ok(await at(240),"stopped draft retains the chosen start");
      await draft.getByRole("button",{name:"播放",exact:true}).click();
      await draft.getByRole("button",{name:"暂停",exact:true}).waitFor();
      await room.mouse.move(pad.x+230,top+15);
      await room.mouse.down();
      await room.mouse.move(pad.x+150,top+55,{steps:6});
      assert.ok(await at(150));
      await room.mouse.up();
      await draft.getByRole("button",{name:"暂停",exact:true}).waitFor();
      assert.equal((await sent()).length,2,"draft playback never touches the project transport");
      await draft.getByRole("button",{name:"关闭音乐草稿"}).click();
    }

    async function checkReadout() {
      const strip = page.locator("#project-readout");
      const data = strip.locator("dd");
      const assertData = async expected => {
        await page.waitForFunction(values =>
          JSON.stringify([...document.querySelectorAll("#project-readout dd")].map(el=>el.textContent))===JSON.stringify(values),expected);
      };
      assert.equal(await page.locator("#playhead-bpm").textContent(),"120");
      assert.equal(await page.locator("#playhead-meter").textContent(),"4/4");
      assert.ok(await page.locator("#song-structure .song-section").filter({hasText:"前奏"}).isVisible());
      assert.ok(await page.locator("#song-chords").isVisible());
      assert.ok(await page.locator("#song-markers").isHidden());
      await rows.nth(2).locator(".track-identity").click();
      await assertData(["吉他音色","1"]);
      await rows.nth(2).locator(".clip").click();
      await assertData(["3.1.1","4.3.1","4 四分拍"]);
      assert.match(await strip.getAttribute("aria-label"),/当前音乐信息/);
      assert.equal(await strip.locator("[data-readout-title]").textContent(),"片段3");
      const viewport = page.locator("#timeline-viewport");
      const rulerBox = await viewport.boundingBox();
      await viewport.click({position:{x:Math.min(rulerBox.width-4,270),y:18}});
      await page.waitForFunction(() => document.querySelector("#playhead-bpm").textContent==="92.5");
      assert.equal(await page.locator("#playhead-meter").textContent(),"6/8");
      // A ruler click clears reference focus; reselect to capture measured clip details.
      await rows.nth(2).locator(".clip").click();
      await assertData(["3.1.1","4.3.1","4 四分拍"]);
      assert.equal(await data.count(),3);
      if (process.env.REIDOM_READOUT_CAPTURE && width===1440) await page.screenshot({path:process.env.REIDOM_READOUT_CAPTURE});
      await strip.getByRole("button",{name:"查看音符"}).click();
      await page.locator("#piano-roll").waitFor();
      await page.locator("#close-editor").click();
      await page.locator("#edit-mode").click();
      await page.locator('#app-shell[data-edit-mode="manual"]').waitFor();
      assert.ok(await page.locator(".control-bar").evaluate(el=>el.scrollWidth <= el.clientWidth+1));
      await page.locator("#edit-mode").click();
      await page.locator('#app-shell[data-edit-mode="ai"]').waitFor();
    }

    async function checkDraftCopy() {
      const toggle = page.locator("#dock-assistant");
      if (await toggle.getAttribute("aria-expanded") === "true") await toggle.click();
      assert.equal(await toggle.getAttribute("aria-expanded"), "false");
      let room;
      const openDraft = async () => {
        await page.locator("#edit-menu summary").click();
        await page.locator("#command-palette").click();
        const menu = page.getByRole("dialog", { name:"操作" });
        await menu.getByRole("searchbox").fill("Codex");
        const popup=page.waitForEvent("popup");
        await menu.getByRole("button", { name:"绘制音乐草稿" }).click();
        room=await popup;
        const draft = room.getByRole("dialog", { name:"试奏室" });
        await draft.waitFor();
        return draft;
      };
      const draft = await openDraft();
      const copy = draft.getByRole("button", { name:"复制给 Codex" });
      assert.ok(await copy.isDisabled());
      const source=draft.getByLabel("音色");
      await room.waitForFunction(()=>window.practiceCalls.some(c=>c.args?.input?.instrument==="starter.piano"));
      await source.selectOption("local.fixture:0");
      await room.waitForFunction(()=>window.practiceCalls.some(c=>c.args?.input?.soundfont?.pack_id==="local.fixture"));
      await draft.getByLabel("网格",{exact:true}).selectOption(String(1/3));
      await draft.locator("[data-note-length]").selectOption("custom");
      const custom=draft.getByRole("textbox",{name:"自定义时值（拍）"});
      await custom.fill("0.18");await custom.press("Enter");
      const canvas = draft.locator("canvas");
      const transferText = "Reidom MIDI v1 | offset(beats) duration(beats) pitch velocity channel\n0\t0.25\t67\t91\t2\n0.5\t0.5\t69\t88\t3";
      const copiedNote = await canvas.evaluate((el,text)=>{
        const data=new DataTransfer(); data.setData("text/plain",text);
        el.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
        const copy=new DataTransfer();
        el.dispatchEvent(new ClipboardEvent("copy",{clipboardData:copy,bubbles:true,cancelable:true}));
        return copy.getData("text/plain");
      },transferText);
      assert.equal(copiedNote,transferText.split("\n").slice(0,2).join("\n"));
      await draft.locator("[data-bars]").selectOption("8");
      const slow=draft.getByRole("spinbutton",{name:"试听速度（BPM）"});
      await slow.fill("20"); await slow.press("Enter");
      await draft.getByRole("button",{name:"播放",exact:true}).click();
      await room.waitForFunction(()=>window.practiceCalls.some(c=>c.args?.action==="notes" && c.args.input.tempo===20));
      await draft.getByRole("button",{name:"暂停",exact:true}).click();
      await canvas.press("Control+z");
      assert.ok(await copy.isDisabled(),"one undo removes the whole phrase");
      await slow.fill("120"); await slow.press("Enter");
      await draft.locator("[data-bars]").selectOption("2");
      await canvas.press("Enter");
      await canvas.press("ArrowRight");
      await canvas.press("ArrowUp");
      await canvas.press("Shift+Enter");
      await draft.getByRole("button",{name:"播放",exact:true}).click();
      await canvas.press("ArrowRight"); await canvas.press("Enter");
      await canvas.press("Control+z");
      assert.ok(await draft.getByRole("button",{name:"暂停",exact:true}).isVisible(),"note edits preserve local playback");
      const auditionTempo = draft.getByRole("spinbutton",{name:"试听速度（BPM）"});
      assert.equal(await auditionTempo.inputValue(),"120");
      await auditionTempo.fill("0"); await auditionTempo.press("Enter");
      assert.equal(await auditionTempo.inputValue(),"120");
      await auditionTempo.fill("90"); await auditionTempo.press("Enter");
      await room.waitForFunction(()=>window.practiceCalls.some(c=>c.args?.action==="notes" && c.args.input.tempo===90));
      assert.ok(await draft.getByRole("button",{name:"暂停",exact:true}).isVisible(),"tempo change preserves local playback");
      await source.selectOption("starter.violin");
      await room.waitForFunction(()=>window.practiceCalls.some(c=>c.args?.input?.instrument==="starter.violin"));
      await room.waitForFunction(()=>window.practiceCalls.some(c=>c.args?.action==="notes" && c.args.input.notes.some(n=>n.pitch===61)));
      assert.ok(await draft.getByRole("button",{name:"暂停",exact:true}).isVisible(),"source change preserves local playback");
      await draft.getByRole("button",{name:"VST3…"}).click();
      const plugins=room.getByRole("dialog",{name:"选择 VST3 乐器"});
      await plugins.getByRole("button",{name:"选择插件文件"}).click();
      const classes=plugins.getByRole("combobox");
      assert.deepEqual(await classes.locator("option").allTextContents(),["Fixture synth"]);
      await plugins.getByRole("button",{name:"连接"}).click();
      await room.waitForFunction(()=>window.practiceCalls.some(c=>c.command==="vst3_track"&&c.args.action==="practice_attach"));
      await plugins.waitFor({state:"hidden"});
      await draft.getByRole("button",{name:"暂停",exact:true}).click();
      const preservePitch = draft.getByRole("checkbox", { name:"音高 / 和弦" });
      await preservePitch.check();
      await room.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", { configurable:true, value:{
          writeText: text => { window.copiedDraft = text; return Promise.resolve(); },
        } });
      });
      await copy.click();
      await draft.getByText("已复制，可粘贴到 Codex", { exact:true }).waitFor();
      assert.equal(await toggle.getAttribute("aria-expanded"), "false");
      assert.equal(await page.locator(".music-chip").count(), 0);
      const exported = await room.evaluate(() => window.copiedDraft);
      const payload = JSON.parse(exported.split("```json\n")[1].split("\n```")[0]);
      assert.equal(payload.schema, "reidom-music-input/v1");
      const [material] = payload.materials;
      assert.deepEqual(material.notes.map(note => [note.pitch,note.start_beats,note.duration_beats,note.velocity]),
        [[60,0,.18,82], [61,1/3,.18,115]]);
      assert.ok(!("noteLength" in material),"draft preferences are not a musical event");
      assert.deepEqual(material.preserve, { rhythm:true, pitch:true });
      assert.deepEqual(material.meter, { numerator:4, denominator:4 });
      assert.equal(material.tempo, 120);
      assert.equal(material.time_basis, "relative_quarter_beats");
      assert.ok(await draft.evaluate(el => el.scrollWidth <= el.clientWidth));
      if (process.env.REIDOM_DRAFT_COPY_CAPTURE && width === 1180)
        await draft.screenshot({ path:process.env.REIDOM_DRAFT_COPY_CAPTURE });
      await room.evaluate(() => {
        navigator.clipboard.writeText = () => Promise.reject(new Error("fixture: clipboard blocked"));
      });
      await copy.click();
      const fallback = draft.getByRole("textbox", { name:"音乐草稿复制文本" });
      await fallback.waitFor();
      assert.equal(await fallback.inputValue(), exported);
      assert.ok(await fallback.evaluate(el => el === document.activeElement && el.selectionStart === 0 && el.selectionEnd === el.value.length));
      await preservePitch.uncheck();
      await fallback.waitFor({ state:"hidden" });
      await draft.getByRole("button", { name:"引用到对话" }).click();
      await page.waitForFunction(()=>document.querySelector(".music-chip"));
      await page.locator(".music-chip").first().waitFor();
      assert.ok(!(await page.evaluate(() => window.calls)).some(call =>
        call.command === "ai_send_message" || call.command === "engine_apply_command"));
    }

    async function checkRoll() {
      const textCopy = await page.evaluate(() => {
        const selection = window.getSelection();
        selection.selectAllChildren(document.querySelector("#bar-readout"));
        const data = new DataTransfer();
        const event = new ClipboardEvent("copy",{clipboardData:data,bubbles:true,cancelable:true});
        document.body.dispatchEvent(event);
        selection.removeAllRanges();
        return [event.defaultPrevented,data.types.length];
      });
      assert.deepEqual(textCopy,[false,0],"ordinary page selections keep the native clipboard");
      if (width === 1180) await page.emulateMedia({ reducedMotion:"reduce" });
      await rows.first().locator(".clip").press("Enter");
      const roll = page.locator("#piano-roll");
      await roll.waitFor();
      await page.waitForFunction(() => document.querySelector("#piano-roll").width !== 1280);
      const widthCss = (await roll.boundingBox()).width;
      await roll.click({position:{x:76 + 2*(widthCss-92)/4.56,y:12}});
      await page.waitForFunction(() => document.querySelector("#bar-readout").textContent === "001.3.1");
      const head = page.locator("#roll-playhead");
      assert.ok(await head.isVisible());
      assert.match(await head.evaluate(el=>el.style.transform),/^translateX\(\d+px\)$/);
      const rulerHead = Number.parseFloat(await page.locator("#bar-scale .arrangement-playhead").evaluate(el=>el.style.left));
      assert.equal(rulerHead,64,"the arrangement and the roll use the same sought beat");
      const notePixels = () => roll.evaluate(canvas => {
        const {width,height} = canvas;
        const rgba = canvas.getContext("2d").getImageData(0,0,width,Math.floor(height*.76)).data;
        const result = [];
        let lastColumn = -10;
        for (let x=77;x<width-16;x++) {
          for (let y=26;y<height*.70;y++) {
            const i=(y*width+x)*4;
            if (rgba[i]===39 && rgba[i+1]===124 && rgba[i+2]===112) {
              if (x - lastColumn > 2) {
                const innerX = x+3;
                const first = Math.max(26,y-5), last = Math.min(Math.floor(height*.70),y+8);
                const green = [];
                for (let row=first;row<last;row++) {
                  const pixel = (row*width+innerX)*4;
                  if (rgba[pixel]===39 && rgba[pixel+1]===124 && rgba[pixel+2]===112) green.push(row);
                }
                result.push({x:innerX,y:green[Math.floor(green.length/2)] ?? y});
              }
              lastColumn = x;
              break;
            }
          }
        }
        return result;
      });
      const [a,b] = await notePixels();
      assert.ok(a && b,"both editable note shapes must be visible");
      const count = page.locator("#roll-selection");
      await roll.click({position:a,modifiers:["Control"]});
      await page.waitForFunction(() => document.querySelector("#roll-selection").textContent === "已选 1 个音符");
      const readout = page.locator("#project-readout");
      assert.equal(await readout.locator("[data-readout-title]").textContent(),"C3");
      assert.deepEqual(await readout.locator("dd").allTextContents(),["1.1.3","1.2.4","1.25 四分拍","81"]);
      await roll.click({position:b,modifiers:["Control"]});
      await page.waitForFunction(() => document.querySelector("#roll-selection").textContent === "已选 2 个音符");
      const copied = await roll.evaluate(canvas => {
        const data = new DataTransfer();
        canvas.dispatchEvent(new ClipboardEvent("copy",{clipboardData:data,bubbles:true,cancelable:true}));
        return data.getData("text/plain");
      });
      assert.match(copied,/^Reidom MIDI v1 /);
      assert.equal(copied.trim().split("\n").length,3);
      const paint = await roll.evaluate((canvas, points) => points.map(({x,y}) => {
        const ctx = canvas.getContext("2d");
        const fill = Array.from(ctx.getImageData(x,y,1,1).data.slice(0,3));
        const border = ctx.getImageData(x-4,y-7,22,16).data;
        // Fractional canvas origins antialias the outline at some window sizes.
        const outlined = border.some((red,i) => i%4===0 && red<85 &&
          border[i+1]>red+26 && border[i+2]>border[i+1]+17);
        return { fill, outlined };
      }), [a,b]);
      for (const note of paint) {
        assert.deepEqual(note.fill,[39,124,112],"selection preserves the track's actual fill color");
        assert.ok(note.outlined,"each selected note retains its own visible outline");
      }
      const seam = await roll.evaluate((canvas,{x,y}) => {
        const strip = canvas.getContext("2d").getImageData(x-12,y,13,1).data;
        return Array.from({length:13},(_,i) => {
          const [r,g,b] = strip.slice(i*4,i*4+3);
          return r>126 && b>r*.77 && Math.abs(r-g)<45;
        }).join(",").includes("true,true");
      }, b);
      assert.ok(seam, "even with both notes selected, the space before the second note shows the background");
      // Compare identical outline states: selection covers part of the fill.
      const selectedPixels = await notePixels();
      const headBefore = await head.evaluate(el=>el.style.transform);
      await page.click(".score-switch button:last-child");
      assert.ok(await roll.isHidden());
      await page.click(".score-switch button:first-child");
      await roll.waitFor();
      assert.equal(await count.textContent(),"已选 2 个音符");
      assert.equal(await head.evaluate(el=>el.style.transform),headBefore);
      assert.deepEqual(await notePixels(),selectedPixels,"returning to tracks preserves the roll viewport");
      await roll.click({position:a,modifiers:["Control"]});
      await page.waitForFunction(() => document.querySelector("#roll-selection").textContent === "已选 1 个音符");
      await roll.press("Escape");
      await count.waitFor({state:"hidden"});
      await page.locator("#edit-mode").click();
      await page.locator('#app-shell[data-edit-mode="manual"]').waitFor();
      await page.waitForFunction(() => {
        const canvas=document.querySelector("#piano-roll");
        return canvas.height===Math.floor(canvas.getBoundingClientRect().height * devicePixelRatio);
      });
      const [manualA] = await notePixels();
      await roll.click({position:manualA,modifiers:["Control"]});
      await page.waitForFunction(() => document.querySelector("#roll-selection").textContent === "已选 1 个音符");
      const [,manualB] = await notePixels();
      await roll.click({position:manualB,modifiers:["Control"]});
      await page.waitForFunction(() => document.querySelector("#roll-selection").textContent === "已选 2 个音符");
      assert.ok(await page.locator(".lower-zone-tabs").evaluate(el=>el.scrollWidth<=el.clientWidth));
      if (process.env.REIDOM_ROLL_CAPTURE && width === 1180)
        await page.locator(".editor-panel").screenshot({ path:process.env.REIDOM_ROLL_CAPTURE });
    }
  }
  console.log(process.env.REIDOM_NO_ORBIT_ONLY ? "PASS: optional Orbit, settings, piano roll and playback at three desktop sizes" :
    process.env.REIDOM_RECORD_ONLY ? "PASS: practice keyboard, undo, MIDI and playback at three desktop sizes" :
    process.env.REIDOM_SOUNDS_ONLY ? "PASS: manual source import, custom category and track assignment at three desktop sizes" :
    process.env.REIDOM_RESTART_ONLY ? "PASS: defer, retry, save and restart at three desktop sizes" :
    process.env.REIDOM_SETTINGS_ONLY ? "PASS: settings navigation, key replacement, retry, provider creation and locale at three desktop sizes" :
    process.env.REIDOM_MANUAL_FLOW_ONLY ? "PASS: first track, empty instrument lane, bar-nine clip, piano-roll entry and selected-note quantize at three desktop sizes" :
    process.env.REIDOM_CHROME_ONLY ? "PASS: title bar deck, project header, locale and window controls at three desktop sizes" :
    process.env.REIDOM_DOCK_ONLY ? "PASS: assistant, project library and dock behavior at three desktop sizes" :
    process.env.REIDOM_AUDIO_OUTPUT_ONLY ? "PASS: audio output settings at three desktop sizes" :
    process.env.REIDOM_IMPORT_PREVIEW_ONLY ? "PASS: library-only import in AI mode and independent arrangement preview at three sizes" :
    process.env.REIDOM_DRAFT_COPY_ONLY ? "PASS: standalone draft, exact Codex handoff, clipboard fallback and internal attachment at three desktop sizes" :
    process.env.REIDOM_AGENT_ONLY ? "PASS: application-wide agent install prompt, retry, clipboard and fallback at three desktop sizes" :
    process.env.REIDOM_CHORD_ONLY ? "PASS: piano-roll chord name and selection at three desktop sizes" :
    process.env.REIDOM_VST3_UI_ONLY ? "PASS: VST3 instrument selection, attachment and fallback at three desktop sizes" :
    process.env.REIDOM_RANGE_ONLY ? "PASS: sound range notices and pause during polling at three desktop sizes" :
    process.env.REIDOM_FOLLOW_ONLY ? "PASS: long clip playback at three desktop sizes" :
    process.env.REIDOM_ROLL_ONLY ? "PASS: piano-roll selection and outline at three desktop sizes" :
    process.env.REIDOM_SEEK_ONLY ? "PASS: captured playhead drag in arrangement, roll and independent draft at three desktop sizes" :
    process.env.REIDOM_READOUT_ONLY ? "PASS: project, track, and clip facts at three desktop sizes" :
    "PASS: arrangement, mix, music input, and piano-roll Ctrl selection/paint at three desktop sizes");
} finally {
  await browser.close();
  http.close();
}
