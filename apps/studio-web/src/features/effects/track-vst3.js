import { t } from "../../shared/i18n.js";

export function createTrackVst3({ getTarget, choose, apply, canEdit, instrument = false }) {
  const root=document.createElement("section");
  root.className=instrument ? "mix-plugin vst3-instrument-source" : "mix-plugin mix-vst3";
  const nameOfKind = instrument ? "乐器" : "效果器";
  const field = instrument ? "vst3_instrument" : "vst3";
  root.innerHTML=`<h3>${instrument ? "VST3 乐器音源" : "VST3 效果"}</h3><p data-name></p><div class="vst3-source-row">
    <button type="button" data-vst="open" hidden>打开插件</button>
    <button type="button" data-vst="bypass" hidden>旁路</button>
    </div><details class="mix-plugin-options"><summary>${t("mixManage")}</summary>
    <div class="mix-plugin-actions">
    <button type="button" data-vst="attach">添加${nameOfKind}…</button>
    <button type="button" data-vst="save" hidden>保存插件设置</button>
    <button type="button" data-vst="remove" hidden>移除</button>
    </div></details><p role="status" hidden></p>`;
  const element=selector=>root.querySelector(selector), name=element("[data-name]"), msg=element("[role=status]");
  let busy=false;
  const options=element("details"), actions=element(".mix-plugin-actions"), attach=element('[data-vst="attach"]');
  function sync(track) {
    const slot=track?.[field];
    if (!slot || !slot.active) {
      if (attach.parentElement===actions) options.before(attach);
    } else if (attach.parentElement!==actions) actions.prepend(attach);
    options.hidden=!slot;
    if (!slot) options.open=false;
    root.hidden=!choose;
    name.hidden=!slot;
    name.textContent=slot ? slot.name+(slot.active ? slot.dropouts && !slot.bypass ? (instrument ? " · 曾丢失音频块" : " · 曾回退干声") : "" : " · 未连接") : "";
    for (const button of root.querySelectorAll("button")) {
      const action=button.dataset.vst;
      button.disabled=busy || !canEdit();
      button.hidden=action!=="attach" && (!slot || ((action==="open" || action==="save") && !slot.active));
      if (action==="open" && !slot?.has_editor) button.hidden=true;
      if (action==="bypass") {
        button.textContent=instrument ? (slot?.bypass ? "启用插件" : "使用备用音源") : (slot?.bypass ? "取消旁路" : "旁路");
        button.setAttribute("aria-pressed",String(Boolean(slot?.bypass)));
      }
    }
    element('[data-vst="attach"]').textContent=slot ? slot.active ? `更换${nameOfKind}…` : `重新连接${nameOfKind}…` : `添加${nameOfKind}…`;
  }
  function report(text) { msg.hidden=!text; msg.textContent=text; }
  async function action(owner, cmd, session, classId) {
    const current=getTarget();
    if (!canEdit() || current?.key!==owner.key || current.revision!==owner.revision ||
        current.track.track_id!==owner.track.track_id || current.track[field]?.id!==owner.track[field]?.id)
      throw new Error("轨道或编辑状态已变化");
    await apply(owner.track,cmd,session,classId,instrument);
  }
  root.addEventListener("click",async event=>{
    const target=event.target.closest("[data-vst]"), owner=getTarget();
    if (!target || !owner || busy || !canEdit()) return;
    const cmd=target.dataset.vst;
    report("");
    if (cmd==="attach") {
      openChooser({choose, instrument, pinned:owner.track[field]?.class_id, commit:(session,id)=>action(owner,cmd,session,id)});
      return;
    }
    busy=true; sync(owner.track);
    try {
      await action(owner,cmd);
      if (cmd==="save") report("插件设置已保存");
    } catch (error) { report(error.message || String(error)); }
    finally { busy=false; sync(getTarget()?.track); }
  });
  return {root,sync};
}

export function openChooser({choose, pinned, commit, instrument, fromPractice = false}) {
  const nameOfKind = instrument ? "乐器" : "效果器";
  if (document.querySelector(fromPractice ? "dialog[open]:not(.music-draft-dialog)" : "dialog[open]")) return;
  const focus=document.activeElement, dialog=document.createElement("dialog");
  dialog.className="settings-dialog new-project-dialog app-dialog";
  dialog.setAttribute("aria-labelledby","vst-attach-title");
  dialog.innerHTML=`<form><h2 id="vst-attach-title">选择 VST3 ${nameOfKind}</h2>
  <p>只加载你信任的本地插件。</p><div class="vst3-source-row">
  <button type="button" data-file>选择插件文件</button>
  <button type="button" data-bundle>选择插件包</button></div>
  <label>${nameOfKind}<select disabled></select></label><p role="status" hidden></p>
  <footer><button type="button" data-cancel>取消</button><button type="submit" class="dialog-primary" disabled>连接</button></footer></form>`;
  const form=dialog.querySelector("form"), control=kind=>dialog.querySelector(kind);
  const select=control("select"), msg=control("[role=status]");
  let busy=false, session=null;
  function sync(text="") {
    for (const button of form.querySelectorAll("button")) button.disabled=busy || (button.type==="submit" && !select.value);
    select.disabled=busy || !select.length;
    msg.hidden=!text; msg.textContent=text;
  }
  async function pick(bundle) {
    busy=true; sync("正在读取插件…");
    try {
      const result=await choose(bundle);
      if (!result) { busy=false; sync(); return; }
      session=result.session;
      const entries=result.classes.filter(item=>Boolean(item.instrument)===instrument);
      select.replaceChildren(...entries.map(item=>new Option(item.name,item.id)));
      if (entries.some(item=>item.id===pinned)) select.value=pinned;
      busy=false; sync(entries.length?"":`没有可挂轨的 VST3 ${nameOfKind}`);
    } catch (error) { busy=false; sync(error.message || String(error)); }
  }
  control("[data-file]").onclick=()=>void pick(false);
  control("[data-bundle]").onclick=()=>void pick(true);
  control("[data-cancel]").onclick=()=>dialog.close();
  dialog.addEventListener("cancel",event=>{if(busy)event.preventDefault();});
  form.onsubmit=async event=>{
    event.preventDefault();
    if (busy || !session || !select.value) return;
    busy=true; sync(fromPractice ? "正在载入音色…" : "正在连接轨道…");
    try { await commit(session,select.value,select.selectedOptions[0].text); dialog.close(); }
    catch(error) { busy=false; sync(error.message || String(error)); }
  };
  dialog.addEventListener("close",()=>{
    dialog.remove();
    if (!focus?.isConnected) return;
    const folded=focus.closest("details:not([open])");
    (folded?.querySelector("summary") ?? focus).focus();
  },{once:true});
  document.body.append(dialog); dialog.showModal(); control("[data-file]").focus();
}
