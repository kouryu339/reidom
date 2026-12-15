import assert from "node:assert/strict";
import { createLoadFixture, loadProfiles } from "./daw-load-fixture.mjs";

for (const [profile, count] of Object.entries(loadProfiles)) {
  const project = createLoadFixture(profile);
  const notes = project.clips.flatMap(clip => clip.notes);
  assert.equal(project.tracks.length,count.tracks);
  assert.equal(notes.length,count.notes);
  assert.equal(new Set(notes.map(note=>note.note_id)).size,count.notes);
  assert.ok(notes.some(note=>note.duration_beats===24));
  assert.ok(notes.some(note=>note.start_beats>=320));
  assert.ok(project.clips.every(clip=>clip.notes.every(note=>note.start_beats>=clip.start_beats &&
    note.start_beats+note.duration_beats<=clip.start_beats+clip.duration_beats)));
  assert.ok(notes.every(note=>note.start_beats>=320 || note.start_beats+note.duration_beats<=256));
  const request = JSON.stringify({method:"project.import_json",project});
  assert.ok(Buffer.byteLength(request)<16*1024*1024);
  assert.equal(request,JSON.stringify({method:"project.import_json",project:createLoadFixture(profile)}));
}
assert.throws(()=>createLoadFixture("constructor"),/Expected/);
console.log("PASS: deterministic 8/24/64-track fixtures with 4096/16384/65536 notes, clipped bounds, silence and IPC size");
