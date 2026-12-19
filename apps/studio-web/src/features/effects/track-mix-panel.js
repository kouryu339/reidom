import { installDial } from "./mix-dial.js";
import { editVoices } from "./voice-editor.js";
import { trackSoundLabel, trackInstrumentId } from "../audio/instrument-catalog.js";
import { formatGain, formatPan } from "../audio/mix-values.js";
import { effectPresetPatch, effects } from "./effect-catalog.js";
import { createTrackMixSession } from "./track-mix-session.js";
import { openTrackGainAutomation } from "./track-gain-automation.js";
import { t } from "../../shared/i18n.js";
import { createTrackVst3 } from "./track-vst3.js";

export function createTrackMixPanel({
  root, getTarget, execute, canEdit, chooseSound, openMaster, canReturnToNotes, returnToNotes, onClose,
  getVoiceClips = () => [], getAutomationBeat = () => 0, getProjectEndBeat = () => 4,
  chooseVst3, applyVst3,
}) {
  const session = createTrackMixSession({ getTarget, canEdit, execute });
  const drafts = new WeakSet();
  const pending = new WeakMap();
  let view = null;
  async function commit(control, type, makePayload) {
    if (!root.contains(control)) return;
    drafts.delete(control);
    pending.set(control, (pending.get(control) || 0) + 1);
    try {
      await session.submit(type, makePayload);
    } finally {
      pending.set(control, pending.get(control) - 1);
      render();
    }
  }

  function bindRange(container, label, min, max, step, format, type, makePayload) {
    const dial = format === formatGain || format === formatPan;
    const field = element(dial ? "div" : "label", "mix-range");
    const caption = element("span", "mix-range-caption");
    const output = element("output");
    const input = element("input");
    input.type = "range";
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.setAttribute("aria-label", label);
    const title = element("span","",label);
    const rotate = dial ? installDial(field,input,title,output,format===formatPan) : null;
    if (!dial) {
      caption.append(title,output);
      field.append(caption,input);
    }
    const paint = () => {
      output.textContent = format(input.valueAsNumber);
      input.style.setProperty("--mix-value", ((input.valueAsNumber-min)/(max-min)*100)+"%");
      rotate?.();
    };
    container.append(field);
    input.addEventListener("input", () => {
      drafts.add(input);
      paint();
    });
    input.addEventListener("change", () => {
      const value = Number(input.value);
      void commit(input, type, track => makePayload(value, track));
    });
    input.addEventListener("pointercancel", () => {
      drafts.delete(input);
      render();
    });
    return {
      sync(value) {
        if (!drafts.has(input) && !pending.get(input)) input.value = String(value);
        paint();
      },
    };
  }

  function createSwitch(text, action) {
    const button = makeButton(text, action, "mix-switch");
    button.setAttribute("aria-pressed", "false");
    return button;
  }

  function createEffect(definition) {
    const { id, name, parameters, presets } = definition;
    const row = element("section", "mix-effect");
    const disclosure = element("details", "mix-effect-details");
    const summary = element("summary", "", name);
    const details = element("div", "mix-effect-settings");
    const presetLabel = element("label", "mix-preset");
    const preset = element("select");
    preset.setAttribute("aria-label", name + "预设");
    preset.title = "选择预设会启用此效果";
    preset.append(new Option("选用预设", ""), ...presets.map(item => new Option(item.name, item.id)),
      new Option("默认参数", "default"));
    presetLabel.append(element("span", "", "预设"), preset);
    details.append(presetLabel);
    preset.addEventListener("change", () => {
      const patch = effectPresetPatch(id, preset.value);
      preset.value = "";
      if (patch) void commit(preset, "effects.set_state", () => patch);
    });
    const ranges = parameters.map(parameter => bindRange(
      details, parameter.label, parameter.min, parameter.max, parameter.step,
      value => formatParameter(value, parameter.unit), "effects.set_state",
      value => ({ effect:id, parameters:{ [parameter.key]:value } }),
    ));
    disclosure.append(summary, details);
    const power = createSwitch("旁路", () => void commit(power, "effects.set_state", track => ({
      effect:id, enabled:!track.effects?.[id]?.enabled,
    })));
    power.setAttribute("aria-label", name + "启用");
    row.append(disclosure, power);
    return { row, disclosure, summary, sync(track) {
      const settings = track.effects?.[id] || {};
      power.textContent = settings.enabled ? "已启用" : "旁路";
      power.setAttribute("aria-pressed", String(Boolean(settings.enabled)));
      ranges.forEach((range, index) => {
        const parameter = parameters[index];
        range.sync(settings[parameter.key] ?? parameter.fallback);
      });
    }};
  }

  function mount(target) {
    const header = element("header", "mix-panel-header");
    const name = element("input","mix-title");
    name.type = "text";
    name.maxLength = 80;
    name.setAttribute("aria-label","轨道名称");
    name.readOnly = true;
    name.title = "双击或按 F2 重命名";
    const rename = () => {
      if (!canEdit()) return;
      name.readOnly = false;
      name.focus();
      name.select();
    };
    name.ondblclick = rename;
    name.onkeydown = event => {
      if (event.key==="F2" || (name.readOnly && event.key==="Enter")) {
        event.preventDefault(); rename();
      } else if (event.key==="Escape" || event.key==="Enter") {
        event.stopPropagation();
        if (event.key==="Escape") name.value = getTarget()?.track.name || "";
        name.blur();
      }
    };
    name.onblur = () => {
      name.readOnly = true;
      const next = name.value.trim();
      if (next && next !== getTarget()?.track.name) void commit(name,"tracks.rename",()=>({name:next}));
      else render();
    };
    const meter = element("div","audio-meter mix-track-meter");
    meter.dataset.trackMeter = target.track.track_id;
    meter.setAttribute("role","meter");
    meter.setAttribute("aria-valuemin","0");
    meter.setAttribute("aria-valuemax","100");
    meter.setAttribute("aria-valuenow","0");
    meter.setAttribute("aria-label","轨道效果后电平");
    meter.append(element("i"));
    const back = makeButton("返回音符",returnToNotes);
    back.dataset.backToNotes = "";
    const master = makeButton("主输出",openMaster);
    master.dataset.openMasterOutput = "";
    const close = makeButton("×",onClose,"mix-close");
    close.setAttribute("aria-label","关闭");
    close.dataset.closeTrackEffects = "";
    const actions = element("div","mix-header-actions");
    actions.append(back,master,close);
    const body = element("div","track-effects-body");
    const controls = element("section","mix-home");
    const rack = element("section","mix-rack");
    const pages = [controls,rack];
    const tabs = element("div","mix-tabs");
    const nav = (label,run,cls) => {
      const button = makeButton(label,run,cls);
      button.dataset.mixNav = "";
      return button;
    };
    function show(index) {
      pages.forEach((page,i)=>{
        page.hidden = index!==i;
        buttons[i].setAttribute("aria-pressed",String(i===index));
      });
      body.scrollTop = 0;
    }
    const buttons = ["混音","效果器"].map((label,i)=>nav(label,()=>show(i)));
    const performance = makeButton(t("voiceEditor"), () => {
      const owner=getTarget();
      if(!owner || !canEdit()) return;
      const before=JSON.stringify([owner.track.monophonic,owner.track.voice_curves]);
      editVoices({track:owner.track,clips:getVoiceClips(),getBeat:getAutomationBeat,getEnd:getProjectEndBeat,
        save:state=>{
          if(getTarget()?.key!==owner.key || getTarget()?.track.track_id!==owner.track.track_id || !canEdit())
            throw new Error(t("voiceStale"));
          return session.submit("routes.set_state", current=>{
            if(JSON.stringify([current.monophonic,current.voice_curves])!==before) throw new Error(t("voiceStale"));
            return {state};
          },{throwOnError:true});
        }});
    });
    performance.setAttribute("aria-haspopup","dialog");
    tabs.append(...buttons,performance);
    header.append(name,meter,tabs,actions);
    body.append(...pages);
    show(0);
    const strip = element("div","mix-source");
    const instrument = makeButton("",()=>{
      const track = getTarget()?.track;
      if (track && canEdit()) void chooseSound(track);
    },"mix-instrument");
    const icon = element("span","mix-icon");
    icon.setAttribute("aria-hidden","true");
    const source = element("span","mix-source-name");
    const sourceType = element("span");
    const sourceName = element("strong");
    const arrow = element("span","mix-source-arrow");
    arrow.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3 5 5-5 5"/></svg>';
    source.append(sourceType,sourceName);
    instrument.setAttribute("aria-haspopup","dialog");
    instrument.append(icon,source,arrow);
    strip.append(instrument);
    const dials = element("div","mix-dials");
    const rangeVolume = bindRange(dials,"音量",0,1.5,.01,formatGain,"routes.set_state",volume=>({state:{volume}}));
    const automation = makeButton("音量曲线", () => {
      const owner = getTarget();
      if (!owner || !canEdit()) return;
      const points = JSON.stringify(owner.track.gain_points || []);
      openTrackGainAutomation({
        track: owner.track, getBeat:getAutomationBeat, getEnd:getProjectEndBeat,
        apply: draft => {
          if (getTarget()?.key !== owner.key || !canEdit()) throw new Error("轨道或编辑模式已改变，请重新打开曲线");
          return session.submit("routes.set_state", current => {
            if (JSON.stringify(current.gain_points || []) !== points) throw new Error("音量曲线已变化，请重新打开");
            return { state:{ gain_points:draft } };
          }, { throwOnError:true });
        },
      });
    });
    automation.setAttribute("aria-haspopup", "dialog");
    const rangePan = bindRange(dials,"声像",-1,1,.01,formatPan,"routes.set_state",pan=>({state:{pan}}));
    const switches = element("div","mix-track-switches");
    const routes = [["mute","静音"],["solo","独奏"]].map(([key,label])=>{
      const button = createSwitch(label,()=>void commit(button,"routes.set_state",track=>({state:{[key]:!track[key]}})));
      switches.append(button);
      return [key,button];
    });
    switches.append(automation);
    dials.append(switches);
    const chain = element("section","mix-chain");
    const devices = element("div","mix-devices");
    const routing=element("div","mix-routing");
    const group=element("select");
    group.setAttribute("aria-label",t("mixGroup"));
    group.append(new Option(t("mixDirect"),"0"));
    for(let i=1;i<=4;i++) group.append(new Option(t("mixGroup")+" "+i,String(i)));
    group.onchange=()=>{
      const bus=Number(group.value);
      void commit(group,"routes.set_state",()=>({state:{bus}}));
    };
    routing.append(group);
    const send=bindRange(routing,t("mixSend"),0,1,.01,v=>Math.round(v*100)+"%",
      "routes.set_state",room_send=>({state:{room_send}}));
    chain.append(element("h3","","效果链"),devices,routing);
    const list = element("div","mix-effects");
    const rows = effects.map(createEffect);
    const symbols = {
      eq:"M2 26 Q12 26 18 12 T38 16 T64 9",
      compressor:"M4 31 L28 10 L62 4 M28 10 V32",
      delay:"M6 1 V33 M18 6 V29 M30 9 V26 M42 12 V23 M54 15 V20",
      reverb:"M4 15 V19 M10 7 V27 M16 2 V32 M22 10 V24 M28 6 V28 M34 13 V21 M40 9 V25 M46 12 V22 M52 15 V19 M58 16 V18"
    };
    const cards = effects.map(({id,name},index)=>{
      const card = nav(name,()=>{
        show(1);
        rows.forEach((row,i)=>row.disclosure.open=i===index);
        rows[index].summary.focus();
      },"mix-device");
      const graph = element("span");
      graph.innerHTML = `<svg viewBox="0 0 66 34" aria-hidden="true"><path d="${symbols[id]}"/></svg>`;
      card.append(graph);
      return card;
    });
    const add = nav("添加效果",()=>{show(1);buttons[1].focus();},"mix-add");
    devices.append(...cards,add);
    controls.append(strip,dials,chain);
    list.append(...rows.map(item=>item.row));
    rack.append(list);
    let vst3, vst3Instrument;
    if (chooseVst3 && applyVst3) {
      const options = {getTarget,choose:chooseVst3,apply:applyVst3,canEdit};
      vst3 = createTrackVst3(options);
      vst3Instrument = createTrackVst3({...options,instrument:true});
      strip.append(vst3Instrument.root);
      rack.append(vst3.root);
    }
    root.replaceChildren(header, body);
    return {
      key: target.key,
      sync(track,color) {
        back.hidden = !canReturnToNotes?.(track.track_id);
        if (name.readOnly && !pending.get(name)) name.value = track.name || "";
        root.style.setProperty("--channel",color || track.color || "var(--accent)");
        const kind = trackInstrumentId(track);
        if (icon.dataset.kind !== kind) {
          icon.dataset.kind = kind;
          const path = /drum|kit/.test(kind) ? "M3 8 Q12 2 21 8 V17 Q12 23 3 17 Z M3 8 Q12 14 21 8 M5 10 L9 19 L13 11 L17 19 L20 10"
            : /piano|keys/.test(kind) ? "M2 5 H22 V19 H2 Z M7 6 V18 M12 6 V18 M17 6 V18 M6 6 V12 M11 6 V12 M16 6 V12"
            : /bass|guitar/.test(kind) ? "M10 9 Q6 7 6 12 Q0 13 4 19 Q10 24 12 17 Q17 17 15 13 L22 5 L19 2 Z M8 14 L11 17 M12 12 L19 5"
            : "M3 10 V14 M7 6 V18 M11 3 V21 M15 8 V16 M19 5 V19 M22 11 V13";
          icon.innerHTML = `<svg viewBox="0 0 24 24"><path d="${path}"/></svg>`;
        }
        sourceType.textContent = t(track.vst3_instrument ? "mixFallbackSource" : "selSource");
        sourceName.textContent = trackSoundLabel({...track,vst3_instrument:null});
        instrument.title = t("changeSound")+" · "+sourceName.textContent;
        instrument.setAttribute("aria-label",instrument.title);
        rangeVolume.sync(track.volume ?? 0.85);
        automation.textContent = track.gain_points?.length ? `音量曲线 · ${track.gain_points.length} 点` : "音量曲线";
        rangePan.sync(track.pan ?? 0);
        if(!pending.get(group)) group.value=String(track.bus??0);
        send.sync(track.room_send??0);
        cards.forEach((card,i)=>card.hidden=!track.effects?.[effects[i].id]?.enabled);
        for (const [key, button] of routes) {
          button.setAttribute("aria-pressed", String(Boolean(track[key])));
        }
        rows.forEach(effect => effect.sync(track));
        vst3?.sync(track);
        vst3Instrument?.sync(track);
      },
    };
  }

  function render() {
    const target = getTarget();
    if (!target) {
      if (view) root.replaceChildren();
      view = null;
      return;
    }
    if (view?.key !== target.key) view = mount(target);
    view.sync(target.track,target.color);
  }
  return { render };
}

function formatParameter(value, unit) {
  if (unit === "db") return `${value > 0 ? "+" : ""}${value.toFixed(1)} dB`;
  if (unit === "ms") return `${Math.round(value)} ms`;
  if (unit === "ratio") return `${value.toFixed(1)}:1`;
  return `${Math.round(value * 100)}%`;
}

function makeButton(text, action, className) {
  const button = element("button", className, text);
  button.type = "button";
  button.onclick = action;
  return button;
}

function element(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
