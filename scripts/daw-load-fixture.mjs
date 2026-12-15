import { pathToFileURL } from "node:url";

export const loadProfiles = {
  small: { tracks:8, notes:4096 },
  medium: { tracks:24, notes:16384 },
  large: { tracks:64, notes:65536 },
};

const parts = ["piano","bass","pad","drums","guitar","lead"];
const drums = [36,38,42,46];

// Identical input across runs. Two separated sections, with dense attacks and
// long notes in each section, so both empty scans and sustained voices are hit.
export function createLoadFixture(profileName) {
  if (!Object.hasOwn(loadProfiles,profileName)) throw new Error("Expected small, medium or large");
  const { tracks:trackCount, notes:total } = loadProfiles[profileName];
  const tracks = Array.from({length:trackCount}, (_, index) => ({
    track_id:`load-track-${index}`, name:`压力测试 · 轨道 ${index+1}`,
    instrument_ref:parts[index % parts.length], volume:0.17, pan:(index % 9 - 4) / 4,
  }));
  const clips = [];
  let noteNumber = 0;
  for (const [index,track] of tracks.entries()) {
    const count = Math.floor(total / trackCount) + (index < total % trackCount ? 1 : 0);
    for (let section=0;section<2;section++) {
      const start = section ? 320 : 0;
      const notes = [];
      for (let i=section;i<count;i+=2) {
        const tick = Math.floor(i/2);
        const isDrum = track.instrument_ref === "drums";
        notes.push({
          note_id:`load-note-${noteNumber++}`,
          pitch:isDrum ? drums[tick % drums.length] : 40+(tick*7+index*3)%49,
          start_beats:start+(tick % 224)+(tick % 4)/4,
          duration_beats:!isDrum && tick % 31 === 0 ? 24 : isDrum ? 0.125 : 0.5,
          velocity:56+(tick*17+index)%51,
          channel:isDrum ? 10 : 1,
        });
      }
      clips.push({clip_id:`load-clip-${index}-${section}`,track_id:track.track_id,
        name:section ? "后段" : "前段",start_beats:start,duration_beats:256,notes});
    }
  }
  return {
    schema:"reidom-project/v1", format_version:2, project_id:`project-load-${profileName}`,
    name:`Reidom load fixture · ${profileName}`, revision:1,
    time_signatures:[{start_beats:0,numerator:4,denominator:4}], transport:{tempo:120,metronome:false},
    sections:[
      {id:"load-first",name:"前段",start_beats:0,duration_beats:256},
      {id:"load-break",name:"静默间奏",start_beats:256,duration_beats:64},
      {id:"load-last",name:"后段",start_beats:320,duration_beats:256},
    ],
    markers:[], tracks, clips,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!Object.hasOwn(loadProfiles,process.argv[2])) {
    console.error("Usage: node scripts/daw-load-fixture.mjs <small|medium|large> > load.json");
    process.exitCode = 1;
  } else process.stdout.write(JSON.stringify(createLoadFixture(process.argv[2])) + "\n");
}
