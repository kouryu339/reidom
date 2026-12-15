import { createTimelineMap } from "../../shared/musical-time.js";
import { draftBar, DRUM_LANES } from "./music-material.js";

export function auditionWindow(material, tempo = material.tempo) {
  if (material.source === "draft") {
    const hits = material.hits.map(hit => ({ ...hit, pitch: DRUM_LANES.find(lane => lane.id === hit.lane)?.pitch ?? 57,
      instrument: material.instrument, rhythm: true }));
    const notes = material.notes.map(note => ({ ...note, instrument: material.instrument === "drums" ? "piano" : material.instrument }));
    return { length: draftBar(material) * material.bars * 60 / tempo, seconds: beat => beat * 60 / tempo,
      from: 0, to: draftBar(material) * material.bars, voices: material.view === "rhythm" ? (hits.length ? hits : notes) : (notes.length ? notes : hits) };
  }
  const clock = createTimelineMap(material.song.tempo_map.length ? material.song.tempo_map : [{ start_beats: 0, bpm: material.song.tempo }],
    material.song.time_signatures.length ? material.song.time_signatures : [{ start_beats: 0, numerator: 4, denominator: 4 }]);
  const { start_beats: from, end_beats: to } = material.window;
  const seconds = beat => clock.secondsAt(beat) - clock.secondsAt(from);
  const tracks = new Map(material.tracks.map(track => [track.id, track.instrument]));
  return { length: seconds(to), seconds, from, to, voices: material.clips.flatMap(clip =>
    clip.notes.map(note => ({ ...note, instrument: tracks.get(clip.track_id) }))) };
}

export function createMusicAudition() {
  let context, output, limiter, timer, generation = 0;
  function stop() {
    generation++;
    clearTimeout(timer);
    output?.disconnect();
    limiter?.disconnect();
    output = limiter = null;
    if (context) void context.suspend().catch(() => {});
  }
  async function play(material, onFrame = () => {}, { tempo, startBeat, repeat = () => true, revision = () => 0, onEnd } = {}) {
    stop();
    const token = generation;
    const { seconds, from, to, length, voices } = auditionWindow(material, tempo);
    if (!voices.length) throw new Error("没有可试听的音符");
    if (!Number.isFinite(length) || !(length > 0) || (material.source !== "draft" && length > 90)) throw new Error("试听范围无效或过长");
    if (!globalThis.AudioContext) throw new Error("当前音频设备不支持草稿试听");
    context ??= new AudioContext();
    await context.resume();
    if (token !== generation) return false;
    output = context.createGain();
    output.gain.value = .5;
    limiter = context.createDynamicsCompressor();
    output.connect(limiter).connect(context.destination);
    const offset = Number.isFinite(startBeat) ? Math.max(0,Math.min(length-.001,seconds(startBeat))) : 0;
    const firstTime = context.currentTime + .04;
    const epoch = firstTime-offset;
    const events = list => list.map(note => ({
      note, start:seconds(Math.max(from,note.start_beats)), end:seconds(Math.min(to,note.start_beats+note.duration_beats))
    })).filter(v=>v.start<v.end);
    let scheduled=events(voices), previousRevision=revision(), until=offset, stopAt=Infinity;
    for (const v of scheduled) if (v.start<offset && v.end>offset) tone(context, output, v.note, firstTime, v.end-offset);
    function tick() {
      if (token !== generation) return;
      const now=Math.max(offset,context.currentTime-epoch);
      const loop=repeat();
      if (loop) stopAt=Infinity; else if (!Number.isFinite(stopAt)) stopAt=(Math.floor(now/length)+1)*length;
      if (now>=stopAt) { onEnd?.(); return; }
      if (revision()!==previousRevision) {
        previousRevision=revision(); scheduled=events(auditionWindow(material).voices);
      }
      // Schedule only the new slice of the lookahead, never replay the previous slice on edit.
      const begin=Math.max(until,now-.03), horizon=Math.min(stopAt,now+.09);
      for (let pass=Math.floor(begin/length);pass<=Math.floor(horizon/length);pass++) {
        if (!loop && pass>Math.floor(now/length)) break;
        for (const v of scheduled) {
          const at=pass*length+v.start;
          if (at>=begin && at<horizon) tone(context,output,v.note,Math.max(context.currentTime,epoch+at),v.end-v.start);
        }
      }
      until=horizon;
      onFrame(now%length,length);
      timer=setTimeout(tick,30);
    }
    tick();
    return true;
  }
  async function note(pitch,instrument,velocity=74,duration=.19) {
    context ??= new AudioContext();
    await context.resume();
    tone(context,context.destination,{pitch,instrument,velocity},context.currentTime,Math.max(.02,Math.min(2,duration)));
  }
  return { play, note, stop, dispose() { stop(); if (context) void context.close().catch(() => {}); context = null; } };
}

function tone(context, output, note, start, length) {
  const drum = note.instrument?.includes("drum");
  const instrument = note.instrument;
  const end = start + Math.min(length, drum ? .13 : 2.5);
  const oscillator = context.createOscillator(), envelope = context.createGain();
  const frequency = 440 * 2 ** ((note.pitch - 69) / 12);
  oscillator.type = drum ? (note.pitch >= 42 ? "square" : "sine") :
    instrument === "lead" ? "sawtooth" : instrument === "guitar" ? "triangle" : "sine";
  oscillator.frequency.setValueAtTime(drum ? (note.pitch >= 42 ? 970 : note.pitch >= 38 ? 220 : 105) : frequency, start);
  if (drum) oscillator.frequency.exponentialRampToValueAtTime(note.pitch >= 42 ? 400 : 48, end);
  const amplitude = (drum && note.pitch >= 42 ? .026 : .15) * ((note.velocity ?? 80) / 127);
  const attack = Math.min(.014, (end - start) / 3);
  envelope.gain.setValueAtTime(.0001, start);
  envelope.gain.linearRampToValueAtTime(Math.max(.0001, amplitude), start + attack);
  envelope.gain.exponentialRampToValueAtTime(.0001, end);
  oscillator.connect(envelope).connect(output);
  oscillator.start(start);
  oscillator.stop(end + .01);
  oscillator.onended = () => { oscillator.disconnect(); envelope.disconnect(); };
}
