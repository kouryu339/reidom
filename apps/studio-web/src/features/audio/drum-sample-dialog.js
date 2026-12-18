import { createSamplePicker, sampleAccept } from "./sample-picker.js";

export function openDrumSample({ row, current, apply, audition, restoreFocus }) {
  if (document.querySelector("dialog[open]")) return;
  const dialog = document.createElement("dialog");
  dialog.className = "settings-dialog new-project-dialog sound-picker app-dialog";
  dialog.setAttribute("aria-labelledby","drum-sample-title");
  dialog.innerHTML = `<form><h2 id="drum-sample-title"></h2>
    <div class="sample-file-row"><button type="button" data-choose-sample></button><span data-sample-name>WAV / FLAC / AIFF</span></div>
    <input type="file" accept="${sampleAccept}" hidden>
    <p class="sound-picker-feedback" role="status"></p>
    <footer><button type="button" data-reset>恢复内置</button><button type="button" data-preview>试听</button>
    <button type="button" data-cancel>取消</button><button type="submit" class="dialog-primary">应用</button></footer></form>`;
  const form = dialog.querySelector("form"), feedback = form.querySelector("[role=status]");
  const preview = form.querySelector("[data-preview]"), reset = form.querySelector("[data-reset]");
  const submit = form.querySelector('[type="submit"]'), cancel = form.querySelector("[data-cancel]");
  form.querySelector("h2").textContent = row.label + "采样";
  let busy=false;
  function update() {
    picker.mountState(busy);
    reset.disabled = busy;
    reset.hidden = !current;
    preview.disabled = cancel.disabled = busy;
    submit.disabled = busy || !picker.available;
  }
  const report = text => { feedback.textContent=text; };
  const picker = createSamplePicker(form,{current,fixedPitch:row.pitch,update,report,auditionCurrent:audition});
  picker.render();
  async function commit(restore) {
    if (busy) return;
    busy=true; update(); report(""); picker.stop();
    try {
      if (!await apply(restore ? {reset:true} : {sampler:await picker.payload()})) throw new Error("未保存，请重试");
      dialog.close();
    } catch (error) { report(error.message); }
    finally { busy=false; update(); }
  }
  form.onsubmit = event => { event.preventDefault(); if (!submit.disabled) void commit(false); };
  reset.onclick = () => void commit(true);
  preview.onclick = () => void picker.audition().catch(error=>report(error.message));
  cancel.onclick = () => dialog.close();
  dialog.addEventListener("cancel",event=>{ if (busy) event.preventDefault(); });
  dialog.addEventListener("close",()=>{ picker.stop(); dialog.remove(); restoreFocus?.(); },{once:true});
  document.body.append(dialog);
  dialog.showModal();
  form.querySelector("[data-choose-sample]").focus();
}
