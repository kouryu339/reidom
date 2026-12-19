import { effects } from "../effects/effect-catalog.js";
import { t } from "../../shared/i18n.js";
import { formatGain } from "./mix-values.js";

const titles={eq:"mixEq",compressor:"mixComp",delay:"mixDelay",reverb:"mixVerb"};
const names={low_gain_db:"mixLow",mid_gain_db:"mixMid",high_gain_db:"mixHigh",
  threshold_db:"mixThreshold",ratio:"mixRatio",time_ms:"mixTime",feedback:"mixFeedback",
  room_size:"mixSize",mix:"mixWet"};
const percent=v=>Math.round(v*100)+"%";
const signature=p=>JSON.stringify([p.project_id,p.editing?.edit_epoch,p.master]);

function slider(label,value,set,{min=0,max=1,step=.01,format=percent}={}) {
  const field=document.createElement("label");
  field.innerHTML='<span></span><input type="range"><output></output>';
  const [title,range,out]=field.children;
  title.textContent=label;
  Object.assign(range,{min,max,step,value});
  range.setAttribute("aria-label",label);
  range.oninput=()=>{
    out.value=format(range.valueAsNumber);
    set(range.valueAsNumber);
  };
  out.value=format(value);
  return field;
}

function toggle(label,value,set) {
  const el=document.createElement("button");
  el.type="button";
  el.setAttribute("role","switch");
  el.textContent=label;
  const paint=()=>el.setAttribute("aria-checked",String(value));
  el.onclick=()=>{ value=!value; paint(); set(value); };
  paint();
  return el;
}

export function openGroupRack({getProject,execute,canEdit,trigger}) {
  if(document.querySelector("dialog[open]")) return;
  const project=getProject(), master=project.master||{}, before=signature(project);
  const draft=structuredClone({
    bus_gains:master.bus_gains??[1,1,1,1],
    bus_effects:master.bus_effects??[{},{},{},{}],
    limiter:master.limiter??false, room_size:master.room_size??.64,room_return:master.room_return??1,
  });
  const dialog=document.createElement("dialog");
  dialog.className="app-dialog settings-dialog group-rack";
  dialog.setAttribute("aria-labelledby","group-title");
  dialog.innerHTML=`<form>
    <header><h2 id="group-title">${t("groupRack")}</h2></header>
    <nav aria-label="${t("mixGroup")}"></nav>
    <section class="group-level"></section>
    <section class="group-effects"></section>
    <section class="group-room"></section>
    <p role="alert" hidden></p>
    <footer><button type="button">${t("cancel")}</button><button class="dialog-primary">${t("save")}</button></footer>
  </form>`;
  const $=s=>dialog.querySelector(s);
  $("header").append(toggle(t("mixLimit")+" · −1 dBTP",draft.limiter,v=>draft.limiter=v));
  $(".group-room").append(slider(t("mixSize"),draft.room_size,v=>draft.room_size=v),
    slider(t("mixReturn"),draft.room_return,v=>draft.room_return=v));
  function show(index) {
    Array.from($("nav").children).forEach((b,i)=>b.setAttribute("aria-pressed",String(i===index)));
    $(".group-level").replaceChildren(slider(t("mixLevel"),draft.bus_gains[index],
      v=>draft.bus_gains[index]=v,{max:1.5,format:formatGain}));
    const rack=draft.bus_effects[index];
    $(".group-effects").replaceChildren(...effects.map(({id,parameters})=>{
      const settings=rack[id]??={};
      const box=document.createElement("div");
      const controls=document.createElement("section");
      controls.hidden=!settings.enabled;
      box.append(toggle(t(titles[id]),!!settings.enabled,on=>{
        settings.enabled=on;
        controls.hidden=!on;
      }),controls);
      for(const p of parameters) {
        const format=v=>p.unit==="ms"?v+" ms":p.unit==="db"?v+" dB":p.unit==="ratio"?v+":1":percent(v);
        controls.append(slider(t(names[p.key]),settings[p.key]??p.fallback,
          v=>settings[p.key]=v,{...p,format}));
      }
      return box;
    }));
  }
  for(let i=0;i<4;i++) {
    const button=document.createElement("button");
    button.type="button";
    const tracks=project.tracks.filter(track=>track.bus===i+1);
    button.textContent=t("mixGroup")+" "+(i+1)+" · "+tracks.length;
    button.title=t("mixTracks")+": "+(tracks.map(track=>track.name).join(", ")||"—");
    button.onclick=()=>show(i);
    $("nav").append(button);
  }
  show(0);
  const form=$("form");
  $("footer button").onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(form.inert)e.preventDefault();};
  dialog.onclose=()=>{dialog.remove();trigger?.focus({preventScroll:true});};
  form.onsubmit=async e=>{
    e.preventDefault();
    if(form.inert) return;
    form.inert=true;
    try {
      const ok=await execute("master.set_state",()=>{
        if(!canEdit() || signature(getProject())!==before) throw new Error(t("mixConflict"));
        return draft;
      },{quiet:true,throwOnError:true});
      if(!ok) throw new Error(t("mixConflict"));
      dialog.close();
    } catch(err) {
      $("[role=alert]").textContent=err.message;
      $("[role=alert]").hidden=false;
    } finally { form.inert=false; }
  };
  document.body.append(dialog);
  dialog.showModal();
}
