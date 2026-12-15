import { t } from "../../shared/i18n.js";
import { DRUM_LANES, MAX_MUSIC_NOTES } from "./music-material.js";

const keys = "AWSEDFTGYHUJK";
const pads = [36,38,42];

// Recording is a single overdub. The dialog owns the draft and undo stack.
export function bindPracticeRecorder({dialog, draft, start, frame, finish, ping, inform, nativeMidi}) {
  const record = dialog.querySelector("[data-record]");
  const midi = dialog.querySelector("[data-midi]");
  const hint = dialog.querySelector("[data-record-hint]");
  const held = new Map();
  let take, animation, timer, enabled=false, devices=[];
  const beat = (time=performance.now()) => take.from + Math.max(0,time-take.time)*take.tempo/60000;
  async function read(current,action) {
    const batch=await nativeMidi(action);
    if (current!==take) return;
    // The native clock determines durations, independent of IPC jitter.
    current.offset ??= performance.now()-batch.now;
    for (const e of batch.events) input("midi:"+e.id,e.pitch,e.velocity,e.time+current.offset);
    if (!current.ending && batch.now >= (current.checkAt ?? 0)) {
      current.checkAt=batch.now+1000;
      const {inputs}=await nativeMidi("inputs");
      if (JSON.stringify(inputs)!==JSON.stringify(devices)) {
        current.disconnected=true;
        void stop(t("takeMidi"));
      }
    }
    if (!current.ending) timer=setTimeout(()=>poll(current,"read"),40);
  }
  function poll(current,action) {
    current.pending=read(current,action).catch(error=>{
      current.error=String(error);
      if (take===current && !current.ending) void stop();
    });
  }
  function release(id, end) {
    const note = held.get(id);
    if (!note) return;
    held.delete(id);
    note.duration_beats = Math.min(take.end-note.start_beats, Math.max(1/32,end-note.start_beats));
    take.done.push(note);
  }
  function stop(reason="") {
    if (!take) return;
    return take.ending ??= Promise.resolve().then(()=>commit(reason,performance.now()));
  }
  async function commit(reason,until) {
    clearTimeout(timer);
    cancelAnimationFrame(animation);
    if (enabled) {
      await take.pending;
      if (take.offset!=null) {
        try { await read(take,"end"); } catch(error) { take.error??=String(error); }
      }
      if (take.error || take.disconnected) disconnect();
      reason=take.error || reason;
    }
    for (const id of held.keys()) release(id,beat(until));
    const {done,from} = take;
    take = null;
    record.setAttribute("aria-pressed","false");
    record.title = t("takeRecord");
    record.setAttribute("aria-label",record.title);
    hint.hidden = true;
    finish(done.sort((a,b)=>a.start_beats-b.start_beats),from,reason);
  }
  function tick() {
    const now = beat();
    if (now >= take.end) return stop(t("takeEnd"));
    for (const note of held.values()) note.duration_beats = now-note.start_beats;
    frame(now,take.done,held);
    animation = requestAnimationFrame(tick);
  }
  function input(id,pitch,velocity,nativeTime) {
    if (!take || (nativeTime==null && (take.ending || !dialog.open))) return;
    if (!velocity) return release(id,beat(nativeTime));
    const rhythm = draft.view === "rhythm";
    const drums = rhythm && draft.instrument === "drums";
    const lane = drums ? DRUM_LANES.find(row=>row.pitch===pitch)?.id : "hit";
    if (!lane) { hint.textContent=t("takeDrums");return; }
    const first = take.time == null;
    if (first) take.time = nativeTime ?? performance.now();
    const at = first ? take.from : beat(nativeTime);
    if (at >= take.end) return stop(t("takeEnd"));
    release(id,at);
    if (take.done.length+held.size>=take.limit) return stop(t("draftFull"));
    held.set(id,{id:crypto.randomUUID(), start_beats:at, duration_beats:0, velocity,
      ...(rhythm ? {lane} : {pitch})});
    if (nativeTime==null) ping(rhythm && !drums ? 57 : pitch, velocity);
    if (first && !take.ending) {
      hint.textContent = t("takeActive");
      tick();
    }
  }
  record.onclick = () => {
    if (take) return stop();
    const limit = MAX_MUSIC_NOTES-draft.notes.length-draft.hits.length;
    if (limit<=0) return inform(t("draftLimit"));
    const config = start();
    if (!config) return;
    take = {...config,limit,done:[]};
    if (enabled) poll(take,"start");
    record.setAttribute("aria-pressed","true");
    record.title = t("takeStop");
    record.setAttribute("aria-label",record.title);
    hint.hidden = false;
    hint.textContent = t("takeWait")+" · " + (draft.view==="rhythm" ? "A S D" : "A W S E D F T G Y H U J K · C4–C5") + " · "+t("takeSpace");
    record.focus();
  };
  const listeners = new AbortController();
  const options = {capture:true,signal:listeners.signal};
  function key(event) {
    if (!take) return;
    const down = event.type==="keydown";
    if (down && ["Space","Escape"].includes(event.code)) {
      event.preventDefault();event.stopImmediatePropagation();stop();return;
    }
    if (down && (event.ctrlKey || event.metaKey || event.altKey || event.isComposing)) return;
    const index = event.code?.startsWith("Key") ? (draft.view==="rhythm"?"ASD":keys).indexOf(event.code.slice(3)) : -1;
    if (index<0) return;
    event.preventDefault();
    if (!event.repeat) input(event.code,draft.view==="rhythm"?pads[index]:60+index,down?94:0);
  }
  window.addEventListener("keydown",key,options);
  window.addEventListener("keyup",key,options);
  window.addEventListener("blur",()=>stop(),{signal:listeners.signal});
  window.addEventListener("pagehide",()=>stop(),options);
  midi.disabled=!nativeMidi;
  midi.title=nativeMidi ? t("takeDevice") : t("takeDesktop");
  function disconnect() {
    enabled=false;
    devices=[];
    midi.textContent="MIDI";
    midi.setAttribute("aria-pressed","false");
    midi.title=t("takeDevice");
    inform("");
  }
  midi.onclick=async ()=>{
    if (enabled) return disconnect();
    midi.disabled=true;
    record.disabled=true;
    try {
      const {inputs}=await nativeMidi("inputs");
      if (!inputs.length) return inform(t("takeSetup"));
      enabled=true;
      devices=inputs;
      midi.textContent="MIDI · "+inputs.length;
      midi.title=inputs.join("、");
      midi.setAttribute("aria-pressed","true");
      inform(t("takeReady").replace("{device}",midi.title));
    } catch (error) { inform(String(error)); }
    finally { midi.disabled=false;record.disabled=false; }
  };
  dialog.addEventListener("close",()=>{
    listeners.abort(); void stop();
  },{once:true});
  return {get active(){return Boolean(take);}, stop};
}
