import { t } from "../../shared/i18n.js";
import { gainAtBeat } from "./track-gain-automation.js";

export function editVoices({track, clips, getBeat, getEnd, save}) {
  if (document.querySelector("dialog[open]")) return;
  const trigger = document.activeElement;
  const dialog = document.createElement("dialog");
  dialog.className = "settings-dialog app-dialog voice-editor";
  dialog.setAttribute("aria-labelledby","voice-title");
  dialog.innerHTML = `<form>
    <header><h2 id="voice-title">${t("voiceEditor")}</h2>
      <button type="button" role="switch" data-mono>${t("voiceMono")}</button></header>
    <p data-mode></p>
    <div class="voice-tools">
      <select aria-label="${t("voicePart")}"></select>
      <button type="button" data-lane="expression">${t("voiceExpression")}</button>
      <button type="button" data-lane="dynamics">${t("voiceDynamics")}</button>
    </div>
    <div class="voice-plot"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path/></svg><i></i></div>
    <div class="voice-tools">
      <label>${t("voiceBeat")}<input type="number" step="any" min="0" max="100000"></label>
      <label>%<input type="number" step="any" min="0" max="100"></label>
      <button type="button" data-add>${t("voiceAdd")}</button>
      <button type="button" data-remove>${t("voiceRemove")}</button>
    </div>
    <p data-help></p><p role="alert" hidden></p>
    <footer><button type="button" data-cancel>${t("cancel")}</button>
      <button class="dialog-primary">${t("save")}</button></footer>
  </form>`;
  const $ = s => dialog.querySelector(s);
  const form = $("form"), mono = $("[data-mono]"), select = $("select");
  const plot = $(".voice-plot"), error = $("[role=alert]");
  const [beat, level] = dialog.querySelectorAll("input");
  const curves = structuredClone(track.voice_curves || []);
  const ids = new Set(curves.map(row=>row.voice_id));
  for (const clip of clips) if (clip.track_id===track.track_id)
    for (const note of clip.notes || []) ids.add(note.performance?.voice_id || "");
  if (!ids.size) ids.add("");
  for (const id of ids) select.add(new Option(id || t("voiceDefault"), id));
  let lane="expression", selected, dragging, busy=false, end;
  function mode(on) {
    mono.setAttribute("aria-checked",String(on));
    $("[data-mode]").textContent=t(on?"voiceOne":"voiceMany");
  }
  mode(!!track.monophonic);
  mono.onclick=()=>mode(mono.getAttribute("aria-checked")!=="true");
  const row = () => curves.find(c=>c.voice_id===select.value);
  const points = () => row()?.[lane] || [];
  const fail = key => { error.hidden=!key; error.textContent=key?t(key):""; };
  const clamp = n => Math.min(1,Math.max(0,n));
  function draw() {
    const data=points();
    const path=[{beat:0,gain:gainAtBeat(data,0)},...data,{beat:end,gain:gainAtBeat(data,end)}];
    $("path").setAttribute("d",path.map((p,i)=>(i?"L":"M")+p.beat/end*100+" "+(100-100*p.gain)).join(" "));
    $("i").style.left=clamp(getBeat()/end)*100+"%";
    for(const el of plot.querySelectorAll("button")) el.remove();
    for(const point of data) {
      const dot=document.createElement("button");
      dot.type="button";
      dot.style.left=point.beat/end*100+"%";
      dot.style.top=(1-point.gain)*100+"%";
      dot.setAttribute("aria-pressed",String(point===selected));
      dot.title=t("voiceBeat")+" "+point.beat+" · "+Math.round(point.gain*100)+"%";
      dot.setAttribute("aria-label",dot.title);
      dot.onclick=()=>{ selected=point; draw(); beat.focus(); };
      dot.point=point;
      plot.append(dot);
    }
    beat.disabled=level.disabled=$("[data-remove]").disabled=!selected;
    beat.value=selected?.beat??"";
    level.value=selected?Number((selected.gain*100).toFixed(6)):"";
  }
  function switchLane(next) {
    fail();
    lane=next;
    selected=points()[0];
    end=Math.max(4,getEnd(),points().at(-1)?.beat??0);
    for(const button of dialog.querySelectorAll("[data-lane]"))
      button.setAttribute("aria-pressed",String(button.dataset.lane===lane));
    $("[data-help]").textContent=t(track.vst3_instrument && !track.vst3_instrument.bypass ?
      "voicePlugin" : lane==="expression"?"voiceExprHelp":"voiceDynHelp");
    draw();
  }
  select.onchange=()=>switchLane(lane);
  for(const button of dialog.querySelectorAll("[data-lane]"))
    button.onclick=()=>switchLane(button.dataset.lane);
  function update(at, gain, point) {
    if(!Number.isFinite(at) || !Number.isFinite(gain) || at<0 || at>100000 || gain<0 || gain>1 ||
       points().some(p=>p!==point && p.beat===at)) {
      draw(); fail("voiceInvalid"); return false;
    }
    if(!point && (points().length>=256 || (!row() && curves.length>=32))) {
      fail("voiceLimit"); return false;
    }
    if(!row()) curves.push({voice_id:select.value,expression:[],dynamics:[]});
    const data=row()[lane]??=[];
    selected=point || {};
    if(!point) data.push(selected);
    Object.assign(selected,{beat:at,gain});
    data.sort((a,b)=>a.beat-b.beat);
    end=Math.max(end,at);
    fail(); draw(); return true;
  }
  beat.onchange=()=>update(beat.valueAsNumber,selected.gain,selected);
  level.onchange=()=>update(selected.beat,level.valueAsNumber/100,selected);
  $("[data-add]").onclick=()=>{
    const at=getBeat(), existing=points().find(p=>p.beat===at);
    if(update(at,gainAtBeat(points(),at),existing)) { level.focus(); level.select(); }
  };
  $("[data-remove]").onclick=()=>{
    const data=points();
    data.splice(data.indexOf(selected),1);
    if(!row().expression?.length && !row().dynamics?.length) curves.splice(curves.indexOf(row()),1);
    switchLane(lane);
    $("[data-add]").focus();
  };
  function drag(event) {
    const rect=plot.getBoundingClientRect();
    return update(Number((clamp((event.clientX-rect.left)/rect.width)*end).toFixed(3)),
      Math.round(clamp(1-(event.clientY-rect.top)/rect.height)*100)/100,dragging);
  }
  plot.onpointerdown=e=>{
    if(busy || !e.isPrimary || e.button!==0) return;
    e.preventDefault();
    dragging=e.target.point;
    if(!dragging && !drag(e)) return;
    selected=dragging=dragging || selected;
    plot.setPointerCapture(e.pointerId);
    draw();
  };
  plot.onpointermove=e=>{ if(dragging && plot.hasPointerCapture(e.pointerId)) drag(e); };
  plot.onlostpointercapture=()=>{ dragging=null; };
  form.onsubmit=async e=>{
    e.preventDefault();
    if(busy) return;
    busy=form.inert=true;
    try {
      if(await save({monophonic:mono.getAttribute("aria-checked")==="true",voice_curves:curves})) dialog.close();
      else fail("voiceStale");
    } catch (err) { error.textContent=err.message; error.hidden=false; }
    finally { busy=form.inert=false; }
  };
  $("[data-cancel]").onclick=()=>dialog.close();
  dialog.oncancel=e=>{ if(busy) e.preventDefault(); };
  dialog.onclose=()=>{ dialog.remove(); trigger?.focus({preventScroll:true}); };
  switchLane(lane);
  document.body.append(dialog);
  dialog.showModal();
}
