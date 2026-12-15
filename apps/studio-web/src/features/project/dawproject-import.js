import { readZipText } from "../../shared/zip-text.js";
import { createTimelineMap } from "../../shared/musical-time.js";

const child = (node, tag) => node ? Array.from(node.children).find(item => item.tagName === tag) : undefined;
const children = (node, tag) => Array.from(node?.children || []).filter(item => !tag || item.tagName === tag);
const truth = value => value === "true" || value === "1";
const minimumNote = .03125;
const label = (node,fallback) => node?.getAttribute("name")?.trim().slice(0,80) || fallback;
const invalid = description => { throw new Error(`不支持的 DAWproject：${description}`); };
const attr = (node,key,fallback) => {
  const raw = node?.getAttribute(key);
  return raw == null ? fallback : raw.trim() ? Number(raw) : NaN;
};

function readXml(text, root) {
  if (!text || /<!DOCTYPE\b|<!ENTITY\b/i.test(text)) invalid("缺少 XML 或包含外部定义");
  const element = new DOMParser().parseFromString(text,"application/xml").documentElement;
  if (element.tagName !== root || element.querySelector("parsererror")) invalid("XML 格式无效");
  return element;
}

function beatTime(node,key,fallback = NaN) {
  const value = attr(node,key,fallback);
  if (!Number.isFinite(value) || value < 0 || value > 100000) invalid("时间位置超出范围");
  return value;
}

function amount(node, fallback, range) {
  if (!node) return fallback;
  const value = attr(node,"value",fallback), unit = node.getAttribute("unit");
  const result = unit === "decibel" && !range ? Math.pow(10,value/20) : value;
  if (!Number.isFinite(result) || (range ? unit !== "normalized" : !["linear","decibel"].includes(unit)))
    invalid("无法转换通道音量或声像");
  return range ? Math.min(1,Math.max(-1,result*2-1)) : Math.min(1.5,Math.max(0,result));
}

function readTiming(project, arrangement) {
  const transport = child(project,"Transport"), tempo = child(transport,"Tempo"), meter = child(transport,"TimeSignature");
  function readLane(name, parameter, tag, initial, read) {
    const lane = child(arrangement,name);
    if (!lane) return [initial];
    const target = child(lane,"Target")?.getAttribute("parameter");
    const points = children(lane).filter(item=>item.tagName!=="Target");
    if ((lane.hasAttribute("timeUnit") && lane.getAttribute("timeUnit")!=="beats") ||
        (target && target!==parameter?.getAttribute("id")) ||
        points.length>512 || points.some(item=>item.tagName!==tag)) invalid("速度或拍号自动化格式不受支持");
    const entries = points.map(point=>({start_beats:beatTime(point,"time"),...read(point)}))
      .sort((a,b)=>a.start_beats-b.start_beats);
    if (entries[0]?.start_beats!==0) entries.unshift(initial);
    return entries;
  }
  if (tempo && tempo.getAttribute("unit")!=="bpm") invalid("速度单位不是 BPM");
  const tempoLane = child(arrangement,"TempoAutomation");
  if (tempoLane?.hasAttribute("unit") && tempoLane.getAttribute("unit")!=="bpm") invalid("变速单位不是 BPM");
  const tempo_map = readLane("TempoAutomation",tempo,"RealPoint",{start_beats:0,bpm:attr(tempo,"value",120)},point=>{
    const interpolation = point.getAttribute("interpolation");
    if (interpolation && interpolation!=="hold") invalid("暂不支持连续速度曲线");
    return {bpm:attr(point,"value",NaN)};
  });
  const signature = (node, n, d) => ({numerator:attr(node,"numerator",n),denominator:attr(node,"denominator",d)});
  const time_signatures = readLane("TimeSignatureAutomation",meter,"TimeSignaturePoint",
    {start_beats:0,...signature(meter,4,4)},point=>signature(point,NaN,NaN));
  try { createTimelineMap(tempo_map,time_signatures); } catch (error) { invalid(error.message); }
  return {tempo_map,time_signatures};
}

export function convertDawproject(project, metadata, fallbackName, newId = () => crypto.randomUUID()) {
  const warnings = new Set();
  if (!/^1(?:\.0)?$/.test(project.getAttribute("version") || "")) invalid("不认识的版本");
  const arrangement = child(project,"Arrangement");
  const timing = readTiming(project,arrangement);

  const trackLookup = new Map(), volumeLookup = new Map(), clips = [], noteSources = new Map();
  let master = {volume:1,mute:false}, masterId = null, noteCount = 0, sourceCount = 0;
  for (const source of project.querySelectorAll("Arrangement Notes[id]")) {
    const id = source.getAttribute("id");
    if (!id || noteSources.has(id)) invalid("音符来源重复");
    noteSources.set(id,source);
  }
  const structure = children(child(project,"Structure"));
  for (const track of structure) {
    if (track.tagName !== "Track" || child(track,"Track")) invalid("暂不支持独立通道、组轨或嵌套轨道");
    const channel = child(track,"Channel"), role = channel?.getAttribute("role") || "regular";
    if (child(channel,"Devices")?.children.length) warnings.add("插件和音源未转移");
    if (role !== "master") continue;
    if (masterId !== null) invalid("有多个主输出");
    masterId = channel?.getAttribute("id") || "";
    master = {volume:amount(child(channel,"Volume"),1), mute:truth(child(channel,"Mute")?.getAttribute("value"))};
  }
  for (const track of structure) {
    const channel = child(track,"Channel"), role = channel?.getAttribute("role") || "regular";
    if (role === "master") continue;
    const destination = channel?.getAttribute("destination"), type = track.getAttribute("contentType")?.split(/\s+/) || [];
    if (role !== "regular" || (destination && destination !== masterId) || child(channel,"Sends")?.children.length ||
        type.some(value=>!["notes","automation"].includes(value))) invalid("暂不支持音频轨、发送或复杂路由");
    const id = track.getAttribute("id");
    if (!id || trackLookup.has(id) || trackLookup.size >= 64) invalid("轨道标识无效或超过 64 轨");
    const level = child(channel,"Volume");
    const next = { track_id:newId(), name:label(track,"MIDI"), instrument_ref:"piano", role:"midi",
      volume:amount(level,.85), pan:amount(child(channel,"Pan"),0,true), solo:truth(channel?.getAttribute("solo")),
      mute:truth(child(channel,"Mute")?.getAttribute("value")) };
    const color = track.getAttribute("color");
    if (/^#[0-9a-f]{6}$/i.test(color)) next.color = color;
    trackLookup.set(id,next);
    if (level?.getAttribute("id")) volumeLookup.set(level.getAttribute("id"),next);
  }

  function requireBeats(node) {
    if (node.hasAttribute("timeUnit") && node.getAttribute("timeUnit") !== "beats") invalid("暂不支持按秒定位的素材");
  }
  function readClip(clip, track) {
    if (clip.tagName !== "Clip" || !track ||
        ["fadeInTime","fadeOutTime"].some(key=>attr(clip,key,0)!==0) ||
        (clip.hasAttribute("contentTimeUnit") && clip.getAttribute("contentTimeUnit")!=="beats"))
      invalid("片段含淡变或不受支持的定位方式");
    if (["false","0"].includes(clip.getAttribute("enable"))) {
      warnings.add("已跳过停用的片段");
      return;
    }
    const start = beatTime(clip,"time"), playStart = beatTime(clip,"playStart",0);
    const explicitStop = clip.hasAttribute("playStop") ? beatTime(clip,"playStop") : null;
    const duration = beatTime(clip,"duration",explicitStop==null ? NaN : explicitStop-playStart);
    const playStop = explicitStop ?? playStart+duration;
    const looped = clip.hasAttribute("loopEnd") || clip.hasAttribute("loopStart");
    const loopStart = looped ? beatTime(clip,"loopStart") : 0;
    const loopEnd = looped ? beatTime(clip,"loopEnd") : 0;
    const loopLength = loopEnd-loopStart;
    if (duration < minimumNote || start+duration > 100000 || playStop < playStart || clips.length >= 2048 ||
        (looped && (loopLength<minimumNote || playStart>=loopEnd)))
      invalid("片段边界无效或超过工程上限");
    const inline = child(clip,"Notes"), reference = clip.getAttribute("reference");
    const content = reference ? noteSources.get(reference) : inline;
    if ((reference && (!content || inline)) || children(clip).length !== (inline ? 1 : 0)) invalid("只支持可解析的 MIDI 音符片段");
    if (content) requireBeats(content);
    if (looped) warnings.add("循环 MIDI 片段已展开为独立音符");
    if (reference) warnings.add("引用 MIDI 片段已转为独立片段");
    const notes = [];
    const audibleEnd = looped ? Math.min(loopEnd,playStart+duration) : Math.min(playStop,playStart+duration);
    const intro = Math.max(0,audibleEnd-playStart);
    for (const note of children(content)) {
      if (note.tagName !== "Note") invalid("无效的音符对象");
      if (note.children.length || note.hasAttribute("rel")) warnings.add("部分音符表情未转移");
      const time = beatTime(note,"time"), length = beatTime(note,"duration");
      const pitch = attr(note,"key",NaN), channel = attr(note,"channel",0), velocity = attr(note,"vel",.75);
      if (++sourceCount > 65536 || length < minimumNote || time+length>100000 ||
          !Number.isInteger(pitch) || pitch<0 || pitch>127 || !Number.isInteger(channel) || channel<0 || channel>15 ||
          !Number.isFinite(velocity) || velocity<=0 || velocity>1) invalid("音符边界、力度或声道无效");
      function add(from,to,offset) {
        const begin = Math.max(from,time), end = Math.min(to,time+length);
        if (end-begin<minimumNote-1e-9) return;
        if (++noteCount>65536) invalid("循环展开后超过工程音符上限");
        notes.push({note_id:newId(),start_beats:start+offset+(begin-from),duration_beats:Math.max(minimumNote,end-begin),
          pitch,channel:channel+1,velocity:Math.max(1,Math.round(velocity*127))});
      }
      add(playStart,audibleEnd,0);
      if (!looped || Math.min(loopEnd,time+length)-Math.max(loopStart,time)<minimumNote-1e-9) continue;
      for (let offset=intro;offset<duration;offset+=loopLength)
        add(loopStart,loopStart+Math.min(duration-offset,loopLength),offset);
    }
    notes.sort((a,b)=>a.start_beats-b.start_beats || a.pitch-b.pitch);
    clips.push({clip_id:newId(),track_id:track.track_id,name:label(clip,"MIDI 片段"),start_beats:start,duration_beats:duration,notes});
  }
  function readAutomation(node) {
    const track = volumeLookup.get(child(node,"Target")?.getAttribute("parameter"));
    const points = children(node).filter(item=>item.tagName!=="Target");
    if (!track || track.gain_points || node.getAttribute("unit")!=="linear" || points.length>256 ||
        points.some(point=>point.tagName!=="RealPoint" || point.getAttribute("interpolation")!=="linear")) {
      warnings.add("部分自动化未转移"); return;
    }
    const entries = points.map(point=>({beat:beatTime(point,"time"),value:attr(point,"value",NaN)})).sort((a,b)=>a.beat-b.beat);
    if (entries.some(({beat,value},i)=>!Number.isFinite(value) || value<0 || value>2.25 || beat===entries[i-1]?.beat))
      invalid("音量曲线范围无效");
    if (entries.some(entry=>entry.value>track.volume*1.5)) {
      if (entries[0].beat>0) entries.unshift({beat:0,value:track.volume});
      track.volume = Math.max(track.volume,...entries.map(entry=>entry.value/1.5));
    }
    if (entries.length>256) invalid("音量曲线超过点数上限");
    track.gain_points = entries.map(({beat,value})=>({beat,gain:track.volume===0 ? 1 : Math.min(1.5,value/track.volume)}));
  }
  function visit(node, track = null, depth = 0) {
    if (depth>8) invalid("编排层级过深");
    requireBeats(node);
    const trackId = node.getAttribute("track");
    if (trackId) {
      track = trackLookup.get(trackId);
      if (!track) invalid("编排引用未知轨道");
    }
    if (node.tagName === "Lanes") for (const nested of children(node)) visit(nested,track,depth+1);
    else if (node.tagName === "Clips") for (const clip of children(node)) readClip(clip,track);
    else if (node.tagName === "Points") readAutomation(node);
    else invalid("包含音频、场景或其他未支持的时间线");
  }
  const lanes = child(arrangement,"Lanes");
  if (lanes) visit(lanes);
  if (!trackLookup.size || !clips.length) invalid("找不到可编辑的 MIDI 片段");
  if (child(project,"Scenes")?.children.length) warnings.add("现场场景未转移");
  const markerLane = child(arrangement,"Markers");
  if (markerLane) requireBeats(markerLane);
  const markers = children(markerLane,"Marker").map(marker=>({id:newId(),name:label(marker,"标记"),start_beats:beatTime(marker,"time")}))
    .sort((a,b)=>a.start_beats-b.start_beats);
  return {
    project:{schema:"reidom-project/v1",format_version:3,project_id:newId(),
      name:(child(metadata,"Title")?.textContent?.trim() || fallbackName).slice(0,120),
      tracks:[...trackLookup.values()],clips,markers,sections:[],master,...timing},
    warnings:[...warnings],
  };
}

export async function readDawproject(file) {
  if (!file.size || file.size>32*1024*1024) throw new Error("DAWproject 文件必须非空且不超过 32 MiB");
  const files = await readZipText(await file.arrayBuffer(),["project.xml","metadata.xml"]);
  const project = readXml(files.get("project.xml"),"Project");
  const metadata = files.has("metadata.xml") ? readXml(files.get("metadata.xml"),"MetaData") : null;
  return convertDawproject(project,metadata,file.name.replace(/\.dawproject$/i,"") || "导入的作品");
}
