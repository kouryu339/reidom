import { storedZip } from "../../shared/zip-store.js";

const xml = value => String(value ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
  .replace(/[<>&"']/g, c => ({ "<":"&lt;", ">":"&gt;", "&":"&amp;", '"':"&quot;", "'":"&apos;" })[c]);
const fixed = value => String(Number(value.toFixed(9)));
const limit = (value, low, high, fallback) => Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : fallback;
const declaration = '<?xml version="1.0" encoding="UTF-8"?>';
const omitted = "Reidom instruments, samples, effects, track fades, chords, and MIDI controller data are not transferred. Sections become markers.";

function exportClip(clip) {
  const start = clip.start_beats, duration = clip.duration_beats;
  if (!Number.isFinite(start) || start < 0 || !Number.isFinite(duration) || duration <= 0) return "";
  const notes = [];
  for (const note of clip.notes || []) {
    const from = Math.max(start,note.start_beats);
    const to = Math.min(start + duration,note.start_beats + note.duration_beats);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to - from < 1e-9) continue;
    const channel = Math.round(limit(note.channel,1,16,1)) - 1;
    const pitch = Math.round(limit(note.pitch,0,127,60));
    const velocity = limit(note.velocity,1,127,96) / 127;
    notes.push(`<Note time="${fixed(from - start)}" duration="${fixed(to - from)}" channel="${channel}" key="${pitch}" vel="${fixed(velocity)}"/>`);
  }
  return `<Clip name="${xml(clip.name)}" time="${fixed(start)}" duration="${fixed(duration)}" contentTimeUnit="beats" playStart="0" playStop="${fixed(duration)}"><Notes timeUnit="beats">${notes.join("")}</Notes></Clip>`;
}

function exportVolumePoints(track, index, base) {
  const samples = [...(track.gain_points || [])];
  if (!samples.length) return "";
  if (samples[0].beat > 0) samples.unshift({beat:0,gain:1});
  return `<Points timeUnit="beats" unit="linear"><Target parameter="vol${index}"/>${
    samples.map(({beat,gain}) => `<RealPoint time="${fixed(beat)}" value="${fixed(base * gain)}" interpolation="linear"/>`).join("")
  }</Points>`;
}

function exportTiming(project) {
  const tempo = project.tempo_map || [], meter = project.time_signatures || [];
  const tempos = tempo.length > 1 ? `<TempoAutomation timeUnit="beats" unit="bpm"><Target parameter="tempo"/>${
    tempo.map(({start_beats,bpm}) => `<RealPoint time="${fixed(start_beats)}" value="${fixed(bpm)}" interpolation="hold"/>`).join("")
  }</TempoAutomation>` : "";
  const meters = meter.length > 1 ? `<TimeSignatureAutomation timeUnit="beats"><Target parameter="meter"/>${
    meter.map(({start_beats,numerator,denominator}) => `<TimeSignaturePoint time="${fixed(start_beats)}" numerator="${numerator}" denominator="${denominator}"/>`).join("")
  }</TimeSignatureAutomation>` : "";
  return tempos + meters;
}

export function createDawproject(project) {
  const { tracks, clips } = project;
  if (!tracks.length) throw new Error("先给作品添加轨道");
  const clipsByTrack = new Map(tracks.map(track => [track.track_id, []]));
  for (const clip of clips) clipsByTrack.get(clip.track_id)?.push(clip);
  const structure = [], lanes = [];
  tracks.forEach((track, index) => {
    const color = /^#[0-9a-f]{6}$/i.test(track.color) ? ` color="${track.color}"` : "";
    const volume = limit(track.volume,0,1.5,.85);
    const pan = (limit(track.pan,-1,1,0) + 1) / 2;
    structure.push(`<Track id="tr${index}" name="${xml(track.name)}" contentType="notes"${color}>
      <Channel id="ch${index}" role="regular" audioChannels="2" destination="master" solo="${Boolean(track.solo)}">
        <Mute value="${Boolean(track.mute)}"/><Pan unit="normalized" value="${fixed(pan)}"/>
        <Volume id="vol${index}" unit="linear" value="${fixed(volume)}"/>
      </Channel></Track>`);
    const regions = clipsByTrack.get(track.track_id).sort((a,b)=>a.start_beats-b.start_beats).map(exportClip).join("");
    const points = exportVolumePoints(track,index,volume);
    lanes.push(`<Lanes track="tr${index}" timeUnit="beats"><Clips timeUnit="beats">${regions}</Clips>${points}</Lanes>`);
  });
  const markers = [...(project.markers || []), ...(project.sections || [])]
    .filter(marker=>Number.isFinite(marker.start_beats)).sort((a,b)=>a.start_beats-b.start_beats)
    .map(marker=>`<Marker time="${fixed(marker.start_beats)}" name="${xml(marker.name)}"/>`).join("");
  const { numerator = 4, denominator = 4 } = project.time_signatures?.[0] || {};
  const tempo = limit(project.tempo_map?.[0]?.bpm,20,300,120);
  const masterVolume = limit(project.master?.volume,0,1.5,1);
  const projectXml = `${declaration}
<Project version="1.0"><Application name="Reidom" version="0.1.0"/>
  <Transport><Tempo id="tempo" unit="bpm" value="${fixed(tempo)}"/><TimeSignature id="meter" numerator="${numerator}" denominator="${denominator}"/></Transport>
  <Structure><Track id="masterTrack" name="Master" contentType="audio">
    <Channel id="master" role="master" audioChannels="2"><Mute value="${Boolean(project.master?.mute)}"/><Volume unit="linear" value="${fixed(masterVolume)}"/></Channel>
  </Track>${structure.join("")}</Structure>
  <Arrangement><Lanes timeUnit="beats">${lanes.join("")}</Lanes>${markers ? `<Markers timeUnit="beats">${markers}</Markers>` : ""}${exportTiming(project)}</Arrangement>
</Project>`;
  const metadata = `${declaration}<MetaData><Title>${xml(project.name)}</Title><Comment>${omitted}</Comment></MetaData>`;
  const fileName = (project.name || "Reidom").replace(/[\\/:*?"<>|\s]+/g," ").trim().slice(0,80) || "Reidom";
  return { bytes:storedZip([["project.xml",projectXml],["metadata.xml",metadata]]), fileName:`${fileName}.dawproject` };
}
