import { parseBeatLength } from "../../shared/note-time.js";
import { createClipNoteCommit } from "./clip-note-session.js";

export function openNoteProperties({ getContext, execute, returnFocus, noteName }) {
  const source = getContext();
  if (!source.manual || source.ids.length !== 1 || document.querySelector("dialog[open]")) return;
  const note = source.clip?.notes.find(item => item.note_id === source.ids[0]);
  if (!note) return;
  const commit = createClipNoteCommit({ getContext, execute });
  const dialog = document.createElement("dialog");
  dialog.className = "settings-dialog new-project-dialog app-dialog";
  dialog.setAttribute("aria-labelledby","note-properties-title");
  dialog.innerHTML = `<form><h2 id="note-properties-title">音符属性</h2>
    <label>片段内起点（拍）<input name="start" type="number" min="0" step="any" required></label>
    <label>时值（拍）<input name="duration" type="text" maxlength="25" placeholder="1/3" required></label>
    <label>MIDI 音高 <output></output><input name="pitch" type="number" min="0" max="127" step="1" required></label>
    <label>力度<input name="velocity" type="number" min="1" max="127" step="1" required></label>
    <p role="alert" hidden></p><footer><button type="button">取消</button><button type="submit" class="dialog-primary">应用</button></footer></form>`;
  const form = dialog.querySelector("form");
  const fields = Object.fromEntries(["start","duration","pitch","velocity"].map(name=>[name,form.elements.namedItem(name)]));
  fields.start.value = note.start_beats - source.clip.start_beats;
  fields.duration.value = note.duration_beats;
  fields.pitch.value = note.pitch;
  fields.velocity.value = note.velocity;
  const pitchOutput = dialog.querySelector("output");
  const refreshPitch = () => { pitchOutput.textContent = fields.pitch.validity.valid ? noteName(fields.pitch.valueAsNumber) : ""; };
  fields.pitch.oninput = refreshPitch;
  refreshPitch();
  const cancel = dialog.querySelector('[type="button"]'), submit = dialog.querySelector('[type="submit"]');
  const error = dialog.querySelector('[role="alert"]');
  let busy = false;
  cancel.onclick = () => dialog.close();
  dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    const duration = fields.duration.value === String(note.duration_beats) ? note.duration_beats : parseBeatLength(fields.duration.value);
    if (duration === null) {error.textContent="请输入有效时值，例如 0.18 或 1/3"; error.hidden=false; fields.duration.focus(); return;}
    if (fields.start.valueAsNumber + duration > source.clip.duration_beats + 1e-8) {
      error.textContent = "音符需要落在片段范围内";
      error.hidden = false;
      return;
    }
    const edit = { note_id:note.note_id, start_beats:source.clip.start_beats + fields.start.valueAsNumber,
      duration_beats:duration, pitch:fields.pitch.valueAsNumber, velocity:fields.velocity.valueAsNumber };
    busy = true;
    for (const control of [...Object.values(fields),submit,cancel]) control.disabled = true;
    error.hidden = true;
    try {
      if (await commit([edit])) dialog.close();
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
    } finally {
      busy = false;
      for (const control of [...Object.values(fields),submit,cancel]) control.disabled = false;
    }
  };
  dialog.addEventListener("close",() => {
    dialog.remove();
    if (returnFocus?.isConnected) returnFocus.focus();
  },{once:true});
  document.body.append(dialog);
  dialog.showModal();
  fields.start.focus();
}
