import { invoke } from "@tauri-apps/api/core";
import { projectTimeline } from "../../shared/musical-time.js";

// Use the project's real quarter-beat timeline, including tempo and meter changes.
export function excerptRange(project, playhead, selection) {
  const end = (project.clips || []).reduce((max,c)=>Math.max(max,c.start_beats+c.duration_beats),0);
  if (!end) throw Error("作品还没有可以试听的片段");
  const clock=projectTimeline(project);
  const selected=selection?.end_beats>selection?.start_beats && selection.start_beats<end;
  const meter=clock.meterAt(Math.max(0,Math.min(playhead || 0,end-1e-7)));
  const startBeats=selected ? Math.max(0,selection.start_beats) : meter.start;
  const requestedEnd=selected ? selection.end_beats : clock.beatAtPosition(`${meter.number+4}.1.1`);
  const endBeats=Math.min(end,requestedEnd,clock.beatAtSeconds(clock.secondsAt(startBeats)+30));
  return {projectId:project.project_id,revision:project.revision,startBeats,endBeats};
}

export function createExcerptPlayer(getRange) {
  let context, source, generation=0;
  function stop() {
    generation++;
    if (source) {
      source.onended=null;
      source.stop();source.disconnect();source=null;
    }
  }
  async function play(onEnd) {
    stop();
    const token=generation;
    context ??=new AudioContext();
    await context.resume();
    const range=await getRange();
    if (token!==generation) return;
    const bytes=await invoke("practice_excerpt",range);
    if (token!==generation) return;
    const buffer=await context.decodeAudioData(bytes instanceof ArrayBuffer ? bytes : Uint8Array.from(bytes).buffer);
    if (token!==generation) return;
    const next=context.createBufferSource();
    next.buffer=buffer;next.connect(context.destination);
    next.onended=()=>{ next.disconnect(); if (source===next) { source=null; onEnd(); } };
    next.start();source=next;
  }
  return {play,stop,dispose(){stop();if(context)void context.close().catch(()=>{});}};
}
