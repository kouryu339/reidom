import { trackSoundLabel } from "../audio/instrument-catalog.js";
import { projectTimeline } from "../../shared/musical-time.js";
import { t } from "../../shared/i18n.js";

const pitchNames = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"];
const number = value => String(Number(Number(value).toFixed(4)));
const length = beats => `${number(beats)} ${t("unitQuarter")}`;
const field = (label,value) => ({ label,value });

export function musicalLocation(clock, position) {
  const { number:bar, start, beat:unit } = clock.meterAt(position);
  const offset = (position-start)/unit;
  const pulse = Math.floor(offset+1e-8);
  const part = offset-pulse;
  const quarter = Math.round(part*4);
  return Math.abs(part-quarter/4)<1e-8
    ? `${bar}.${pulse+1}.${quarter+1}`
    : `${bar}.${pulse+1} + ${number(part)} ${t("unitBeat")}`;
}

export function spanFields(clock, start, duration) {
  return [
    field(t("selStart"),musicalLocation(clock,start)),
    field(t("selEnd"),musicalLocation(clock,start+duration)),
    field(t("selDuration"),length(duration)),
  ];
}
function rangeFields(clock, first, last) {
  const fields = spanFields(clock,first,last-first);
  fields[2].label = t("selSpan");
  return fields;
}

export function transportFacts(project, beat) {
  if (project.project_id === "empty") return { tempo:"—", meter:"—" };
  const clock = projectTimeline(project);
  const meter = clock.meterAt(beat);
  return { tempo:number(clock.tempoAt(beat)), meter:`${meter.numerator}/${meter.denominator}` };
}

export function describeSelection(project, selection, reference, editorClip) {
  const clock = projectTimeline(project);
  const notes = new Set(selection.selected_note_ids || []);
  const referenced = reference.trackIds.length || reference.clipIds.length;
  const clips = new Set(referenced ? reference.clipIds : selection.selected_clip_ids);
  const tracks = new Set(referenced ? reference.trackIds : selection.selected_track_ids);
  const pickedNotes = !referenced && notes.size && editorClip
    ? (editorClip.notes || []).filter(note => notes.has(note.note_id)) : [];
  if (pickedNotes.length === 1) {
    const note = pickedNotes[0];
    const tone = `${pitchNames[note.pitch % 12]}${Math.floor(note.pitch/12)-1}`;
    return { kind:t("selNote"), title:tone, fields:[
      ...spanFields(clock,note.start_beats,note.duration_beats), field(t("selVelocity"),String(note.velocity)),
    ] };
  }
  if (pickedNotes.length > 1) {
    let first=Infinity,last=0;
    for (const note of pickedNotes) {
      first=Math.min(first,note.start_beats);
      last=Math.max(last,note.start_beats+note.duration_beats);
    }
    return { kind:t("selNote"),title:`${pickedNotes.length} ${t("modelNotes")}`, fields:rangeFields(clock,first,last) };
  }
  const pickedClips = project.clips.filter(clip => clips.has(clip.clip_id));
  const clip = pickedClips.length === 1 ? pickedClips[0]
    : pickedClips.length === 0 && !referenced && tracks.size === 0 ? editorClip : null;
  if (clip) {
    const track = project.tracks.find(candidate=>candidate.track_id===clip.track_id);
    return { kind:t("selClip"), title:clip.name || t("selNoClip"),
      subtitle:track ? [...new Set([track.name,trackSoundLabel(track)])].filter(Boolean).join(" · ") : "",
      fields:spanFields(clock,clip.start_beats,clip.duration_beats),
      action: { type:"clip", id:clip.clip_id, label:t(project.editing?.mode === "manual" ? "editNotes" : "viewNotes") },
    };
  }
  if (pickedClips.length > 1) {
    let first=Infinity,last=0;
    for (const item of pickedClips) {
      first=Math.min(first,item.start_beats);
      last=Math.max(last,item.start_beats+item.duration_beats);
    }
    return { kind:t("selClip"),title:`${pickedClips.length} ${t("selClips")}`,fields:rangeFields(clock,first,last) };
  }
  const pickedTracks = project.tracks.filter(track => tracks.has(track.track_id));
  const { start_beats:start, end_beats:end } = selection.range || {};
  if (!referenced && pickedTracks.length && end > start) {
    return { kind:t("selTime"),title:pickedTracks.length===1 ? pickedTracks[0].name : `${pickedTracks.length} ${t("selTracks")}`,
      fields:rangeFields(clock,start,end) };
  }
  if (pickedTracks.length === 1) {
    const track = pickedTracks[0];
    return { kind:t("selTrack"),title:track.name || t("selNoTrack"),fields:[
      field(t("selSource"),trackSoundLabel(track)), field(t("selClip"),String(project.clips.filter(item=>item.track_id===track.track_id).length)),
      ...(track.mute || track.solo ? [field(t("selStatus"),[track.mute && t("trackMute"),track.solo && t("trackSolo")].filter(Boolean).join(" / "))] : []),
    ], action:{ type:"track",id:track.track_id,label:t("selSound") } };
  }
  if (pickedTracks.length > 1) return { kind:t("selTrack"),title:`${pickedTracks.length} ${t("selTracks")}`,fields:[] };
  return { kind:t("selProject"),title:project.name || t("untitled"),fields:[
    field(t("projectTracks"),String(project.tracks.length)), field(t("projectClips"),String(project.clips.length)),
    field(t("projectSections"),String(project.sections?.length || 0)),
  ] };
}

export function createProjectReadout(root, onAction) {
  const kind = root.querySelector("[data-readout-kind]");
  const identity = root.querySelector(".readout-identity");
  const title = root.querySelector("[data-readout-title]");
  const subtitle = root.querySelector("[data-readout-subtitle]");
  const fields = root.querySelector("[data-readout-fields]");
  const button = root.querySelector("button");
  let action, rendered;
  button.addEventListener("click", () => { if (action) onAction(action); });
  return function render(project, selection, reference, editorClip) {
    root.hidden = project.project_id === "empty";
    if (root.hidden) return;
    const next = describeSelection(project,selection,reference,editorClip);
    const showAction = next.action && !(next.action.type === "clip" && editorClip?.clip_id === next.action.id);
    const key = JSON.stringify([next,showAction]);
    if (key === rendered) return;
    rendered = key;
    action = next.action;
    identity.hidden = next.kind === t("selProject");
    kind.textContent = next.kind;
    title.textContent = title.title = next.title;
    subtitle.hidden = !next.subtitle;
    subtitle.textContent = subtitle.title = next.subtitle || "";
    button.hidden = !showAction;
    button.textContent = action?.label || "";
    fields.replaceChildren(...next.fields.map(({label,value}) => {
      const group = document.createElement("div");
      const name = document.createElement("dt");
      const data = document.createElement("dd");
      name.textContent = label;
      data.textContent = data.title = value;
      group.append(name,data);
      return group;
    }));
  };
}
