import { createTimelineMap, projectTimeline } from "../../shared/musical-time.js";

export function openTimingDialog({ getProject, getBeat, execute, onClose }) {
  const origin = getProject(), trigger = document.activeElement;
  const originalTempo = origin.tempo_map?.length ? origin.tempo_map : [{start_beats:0,bpm:120}];
  const originalMeter = origin.time_signatures?.length ? origin.time_signatures : [{start_beats:0,numerator:4,denominator:4}];
  const dialog = document.createElement("dialog");
  dialog.className = "settings-dialog studio-dialog timing-dialog";
  dialog.setAttribute("aria-labelledby","timing-title");
  dialog.innerHTML = `<form><header class="studio-dialog-header"><h2 id="timing-title">速度与拍号</h2></header>
    <div class="studio-dialog-body">
    <fieldset><legend>速度（BPM）</legend><div data-tempo class="timing-points"></div>
      <button type="button" data-add-tempo>在播放头添加速度点</button></fieldset>
    <fieldset><legend>拍号</legend><div data-meter class="timing-points"></div>
      <button type="button" data-add-meter>在当前小节添加拍号</button></fieldset>
    <p data-error role="alert" hidden></p></div>
    <footer class="studio-dialog-footer"><button type="button" data-cancel data-dialog-close>取消</button><button type="submit" class="dialog-primary">保存</button></footer></form>`;
  const form = dialog.querySelector("form"), error = form.querySelector("[data-error]");
  let pending = false;
  const fields = new Map();
  const show = message => { error.hidden = !message; error.textContent = message; };

  function read() {
    const result = {tempo_map:[],time_signatures:[]};
    for (const {kind,beat,value,denominator} of fields.values()) {
      const start_beats = beat.valueAsNumber;
      if (kind==="tempo") result.tempo_map.push({start_beats,bpm:value.valueAsNumber});
      else result.time_signatures.push({start_beats,numerator:value.valueAsNumber,denominator:Number(denominator.value)});
    }
    for (const list of Object.values(result)) list.sort((a,b)=>a.start_beats-b.start_beats);
    createTimelineMap(result.tempo_map,result.time_signatures);
    return result;
  }
  function row(kind, point) {
    const element = document.createElement("div");
    element.className = "timing-point";
    element.dataset.kind = kind;
    const base = point.start_beats===0;
    element.innerHTML = `<label>位置（四分音符拍）<input type="number" min="0" max="100000" step="any" required></label>
      ${kind==="tempo" ? '<label>速度<input type="number" min="20" max="300" step="any" required></label>' :
      '<label>分子<input type="number" min="1" max="32" step="1" required></label><label>分母<select><option>1</option><option>2</option><option>4</option><option>8</option><option>16</option><option>32</option></select></label>'}
      <button type="button"${base?" hidden":""}>移除</button>`;
    const [beat,value] = element.querySelectorAll("input");
    const denominator = element.querySelector("select");
    beat.value = String(point.start_beats); beat.readOnly = base;
    value.value = String(kind==="tempo"? point.bpm : point.numerator);
    if (denominator) denominator.value=String(point.denominator);
    element.querySelector("button").onclick = () => {
      fields.delete(element);
      element.remove();
      form.querySelector(`[data-add-${kind}]`).focus();
    };
    fields.set(element,{kind,beat,value,denominator});
    const list = form.querySelector(`[data-${kind}]`);
    const after = [...list.children].find(entry=>fields.get(entry).beat.valueAsNumber > point.start_beats);
    list.insertBefore(element,after ?? null);
    return value;
  }
  for (const point of originalTempo) row("tempo",point);
  for (const point of originalMeter) row("meter",point);
  function add(kind) {
    try {
      const current=read(), clock=createTimelineMap(current.tempo_map,current.time_signatures);
      const cursor = Math.max(0,getBeat());
      const meter = clock.meterAt(cursor);
      const beat = kind==="tempo" ? Math.round(cursor*16)/16 : meter.start;
      const existing = [...fields.values()].find(field=>field.kind===kind && field.beat.valueAsNumber===beat);
      if (existing) { existing.value.focus(); return; }
      if ((kind==="tempo"?current.tempo_map:current.time_signatures).length>=512) throw new Error("已达到 512 个变化点");
      row(kind,{start_beats:beat,bpm:clock.tempoAt(beat),...meter}).focus();
    } catch (failure) { show(failure.message); }
  }
  form.querySelector("[data-add-tempo]").onclick = () => add("tempo");
  form.querySelector("[data-add-meter]").onclick = () => add("meter");
  form.querySelector("[data-cancel]").onclick = () => dialog.close();
  form.addEventListener("input",()=>show(""));
  dialog.addEventListener("cancel",event=>{ if (pending) event.preventDefault(); });
  form.onsubmit = async event => {
    event.preventDefault();
    if (pending) return;
    const buttons=[...form.querySelectorAll("button,input,select")];
    try {
      const payload=read();
      pending=true; buttons.forEach(control=>control.disabled=true); show("");
      if (!await execute("song.set_structure",()=>{
        const current=getProject();
        if (current.project_id!==origin.project_id || current.editing?.edit_epoch!==origin.editing?.edit_epoch ||
            current.revision!==origin.revision || current.editing?.mode!=="manual")
          throw new Error("工程已变化，请重新打开");
        return payload;
      },{quiet:true})) throw new Error("未保存，请重试");
      dialog.close();
    } catch (failure) { show(failure.message); }
    finally { pending=false; buttons.forEach(control=>control.disabled=false); }
  };
  dialog.addEventListener("close",()=>{
    dialog.remove();
    if (trigger?.isConnected) trigger.focus({preventScroll:true});
    onClose();
  },{once:true});
  document.body.append(dialog);
  dialog.showModal();
  const meter=projectTimeline(origin).meterAt(getBeat());
  const focus=[...fields.values()].find(field=>field.kind==="meter" && field.beat.valueAsNumber===meter.start);
  (focus?.value || form.querySelector("[data-add-meter]")).focus();
}
