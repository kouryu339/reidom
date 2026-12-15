import { invoke } from "@tauri-apps/api/core";
import { auditionWindow } from "./music-audition.js";

export function createPracticeAudio() {
  const session = crypto.randomUUID();
  let tail = Promise.resolve(), beginning, generation = 0, timer, choice, closed = false;
  const now = () => performance.now()/1000;
  const send = (action,input) => invoke("practice_audio",{session,action,input});
  const enqueue = task => {
    const pending = tail.then(() => {
      if (closed) return;
      beginning ??= send("begin").catch(error => { beginning=undefined; throw error; });
      return beginning.then(task);
    });
    tail = pending.catch(() => {});
    return pending;
  };
  function select(source) {
    return enqueue(async () => {
      const result = source.plugin ?
        await invoke("vst3_track",{action:"practice_attach",target:{session},selection:source.plugin.selection,classId:source.plugin.classId}) :
        await send("select",{instrument:source.pack ? "soundfont" : source.id,
          ...(source.pack && {soundfont:{pack_id:source.pack.id,preset:source.pack.preset}})});
      choice=source;
      return result;
    });
  }
  function stop() {
    ++generation; clearTimeout(timer);
    return beginning ? enqueue(() => send("stop")).catch(() => {}) : Promise.resolve();
  }
  function note(pitch, _instrument, velocity=82, duration=.38) {
    return enqueue(() => choice && send("notes",{notes:[{pitch,velocity,duration:Math.max(.02,Math.min(2,duration)),delay:.006}]}));
  }
  async function play(material,onFrame,{tempo=material.tempo,startBeat,repeat,onEnd,onError}) {
    const stopping=stop(), token=generation;
    await stopping;
    if (closed || token!==generation) return false;
    const {seconds,length,from,to}=auditionWindow(material,tempo);
    if (!Number.isFinite(length) || length<=0) throw Error("无效的试听长度");
    const start=Math.max(0, Math.min(length-.001, seconds(startBeat)));
    const epoch=now()+.065-start;
    let through=start, end=Infinity, first=true;
    async function tick() {
      if (token!==generation || closed) return;
      try {
        const elapsed=now()-epoch;
        if (repeat()) end=Infinity;
        else if (!Number.isFinite(end)) end=(Math.floor(Math.max(start,elapsed)/length)+1)*length;
        if (elapsed>=end) { onEnd(); return; }
        onFrame(Math.max(start,elapsed)%length,length);
        await enqueue(() => {
          if (token!==generation || !choice) return;
          const at=now()-epoch, horizon=Math.min(end,at+.11), list=[];
          const min=Math.max(through,at-.045);
          for (let i=Math.floor(min/length); i<=Math.floor(horizon/length); i++) {
            for (const n of auditionWindow(material).voices) {
              const begin=i*length+seconds(Math.max(from,n.start_beats));
              const finish=i*length+seconds(Math.min(to,n.start_beats+n.duration_beats));
              const seek=first && begin<start && finish>start;
              if (!seek && (begin<min || begin>=horizon)) continue;
              const when=seek ? start : begin;
              const duration=finish-Math.max(when,at);
              if (duration>0) list.push({pitch:n.pitch,velocity:n.velocity,duration,delay:Math.max(0,when-at),
                ...(n.performance ? {performance:n.performance,channel:n.channel??1} : {})});
            }
          }
          if (horizon>through) { through=horizon; first=false; }
          if (list.length) return send("notes",{notes:list.slice(0,64),tempo});
        });
        if (token===generation && !closed) timer=setTimeout(tick,30);
      } catch (error) { if (token===generation) onError(error); }
    }
    void tick();
    return true;
  }
  const midi = action => enqueue(()=>send("midi_"+action));
  return { select, play, note, stop, midi, dispose() { clearTimeout(timer); closed=true; ++generation; } };
}
