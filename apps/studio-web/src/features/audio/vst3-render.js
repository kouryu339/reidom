import { projectTimeline } from "../../shared/musical-time.js";

export function clipToPluginNotes(project, clip) {
  if (!clip) return null;
  const clock=projectTimeline(project), first=clip.start_beats, last=first+clip.duration_beats;
  const origin=clock.secondsAt(first);
  const notes=(clip.notes || []).flatMap(note=>{
    const start=Math.max(first,note.start_beats), end=Math.min(last,note.start_beats+note.duration_beats);
    if (!(end>start)) return [];
    return [{start:clock.secondsAt(start)-origin,end:clock.secondsAt(end)-origin,
      pitch:note.pitch,velocity:note.velocity ?? 96,channel:note.channel ?? 1}];
  });
  return notes.length ? {seconds:clock.secondsAt(last)-origin,notes} : null;
}

export function openVst3Render({ choose, render, getMusic, onSaved }) {
  if (document.querySelector("dialog[open]")) return;
  const focus=document.activeElement, dialog=document.createElement("dialog");
  dialog.className="settings-dialog new-project-dialog app-dialog";
  dialog.setAttribute("aria-labelledby","vst3-title");
  dialog.innerHTML=`<form><h2 id="vst3-title">使用 VST3 导出 WAV</h2>
    <p>只加载信任的插件。不会修改工程。</p>
    <div class="vst3-source-row"><button type="button" data-file>选择插件文件</button>
    <button type="button" data-bundle>选择插件包</button></div>
    <label>插件<select aria-label="插件" disabled></select></label>
    <p role="status"></p>
    <footer><button type="button" data-cancel>关闭</button>
    <button type="submit" class="dialog-primary" disabled>导出 WAV</button></footer></form>`;
  const form=dialog.querySelector("form"), status=form.querySelector("[role=status]");
  const select=form.querySelector("select"), submit=form.querySelector("[type=submit]");
  const file=form.querySelector("[data-file]"), bundle=form.querySelector("[data-bundle]");
  const cancel=form.querySelector("[data-cancel]");
  let selected=null,busy=false;
  const current=()=>selected?.classes[select.selectedIndex];
  function state(message) {
    const plugin=current();
    const canRenderInstrument=plugin?.instrument && Boolean(getMusic());
    file.disabled=bundle.disabled=cancel.disabled=busy;
    select.disabled=busy || !selected;
    submit.disabled=busy || !plugin || (plugin.instrument && !canRenderInstrument);
    if (message!==undefined) status.textContent=message;
    else if (plugin) status.textContent=plugin.instrument ?
      canRenderInstrument ? "以当前选中的 MIDI 片段渲染。" : "先选择一个有音符的 MIDI 片段。" :
      "导出时选择要处理的 WAV。";
  }
  async function selectPlugin(isBundle) {
    if (busy) return;
    busy=true; state("正在读取插件…");
    try {
      const result=await choose(isBundle);
      if (result) {
        selected=result;
        select.replaceChildren(...result.classes.map(plugin=>new Option(
          `${plugin.name} · ${plugin.instrument ? "乐器" : "效果"}`,plugin.id)));
      }
      busy=false; state(selected ? undefined : "");
    } catch (error) { busy=false; state(error.message || String(error)); }
  }
  file.onclick=()=>void selectPlugin(false);
  bundle.onclick=()=>void selectPlugin(true);
  select.onchange=()=>state();
  cancel.onclick=()=>dialog.close();
  dialog.addEventListener("cancel",event=>{ if (busy) event.preventDefault(); });
  form.onsubmit=async event=>{
    event.preventDefault();
    const plugin=current();
    if (!plugin || submit.disabled) return;
    busy=true; state("正在准备插件处理…");
    try {
      const result=await render(selected.session,plugin.id,plugin.instrument ? getMusic() : null);
      if (result) { onSaved(result); dialog.close(); }
      busy=false; state();
    } catch (error) { busy=false; state(error.message || String(error)); }
  };
  dialog.addEventListener("close",()=>{
    dialog.remove();
    if (focus?.isConnected) focus.focus({preventScroll:true});
  },{once:true});
  document.body.append(dialog);
  dialog.showModal();
  file.focus();
}
