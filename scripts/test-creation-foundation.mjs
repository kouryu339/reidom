import { spawn } from "node:child_process";
import net from "node:net";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile, stat, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const directory = await mkdtemp(path.join(tmpdir(), "reidom-foundation-"));
const port = 47131;
const process = spawn(
  path.join(
    root,
    "build/engine-ninja/reidom-engine_artefacts/Release/reidom-engine.exe",
  ),
  ["--port", String(port)],
  {
    env: { ...globalThis.process.env, REIDOM_DOCUMENT_DIR: directory },
    windowsHide: true,
  },
);
const call = (request) =>
  new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: "127.0.0.1", port }, () =>
      socket.end(JSON.stringify(request) + "\n"),
    );
    let text = "";
    socket.setTimeout(10000, () => socket.destroy(new Error("timeout")));
    socket.on("data", (chunk) => (text += chunk));
    socket.on("error", reject);
    socket.on("end", () => {
      try {
        resolve(JSON.parse(text));
      } catch (error) {
        reject(error);
      }
    });
  });
const unwrap = async (request) => {
  const reply = await call(request);
  assert.equal(reply.ok, true, JSON.stringify(reply));
  return reply.result;
};
const doc = () => unwrap({ method: "document.get" });
const user = async (type, payload, send = unwrap) => {
  const d = await doc();
  return send({
    method: "command.apply",
    command: {
      schema: "reidom-command/v2",
      command_id: randomUUID(),
      idempotency_key: randomUUID(),
      project_id: d.project_id,
      base_revision: d.revision,
      source: "user",
      type,
      payload,
    },
  });
};
const vlq = (value) => {
  let bytes = [value & 127];
  while ((value >>= 7) > 0) bytes.unshift((value & 127) | 128);
  return bytes;
};
const midi = (events) => {
  const data = Buffer.from(events);
  const header = Buffer.from([
    77, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, 3, 192, 77, 84, 114, 107, 0, 0, 0,
    0,
  ]);
  header.writeUInt32BE(data.length, 18);
  return Buffer.concat([header, data]).toString("base64");
};
try {
  await new Promise((resolve, reject) => {
    process.stdout.on("data", (chunk) => {
      if (String(chunk).includes("ready")) resolve();
    });
    process.once("exit", (code) => reject(new Error(`engine exited ${code}`)));
  });
  assert.deepEqual(
    (await doc()).song.sections,
    [],
    "new song must not invent sections",
  );
  const initialAudio = await unwrap({method:"devices.get"});
  assert.equal(initialAudio.audio.follow_system_output,true);
  const deviceParams = {method:"devices.configure", midi_input_ids:
    initialAudio.midi_inputs.filter(input=>input.enabled).map(input=>input.id)};
  const revisionBeforeRouting = (await doc()).revision;
  const unknownDevice = await call({...deviceParams, follow_system_output:false, output_device:"__reidom_missing_device__"});
  assert.equal(unknownDevice.error.code,"device_configuration_failed");
  assert.equal((await unwrap({method:"devices.get"})).audio.output_device,initialAudio.audio.output_device);
  if (initialAudio.audio.output_device) {
    const pinned = await unwrap({...deviceParams, follow_system_output:false, output_device:initialAudio.audio.output_device,
      sample_rate:initialAudio.audio.sample_rate, buffer_size:initialAudio.audio.buffer_size});
    assert.equal(pinned.audio.follow_system_output,false);
    await new Promise(resolve => setTimeout(resolve,1350));
    assert.equal((await unwrap({method:"devices.get"})).audio.follow_system_output,false);
    const defaulted = await unwrap({...deviceParams, follow_system_output:true});
    assert.equal(defaulted.audio.follow_system_output,true);
    assert.ok(defaulted.audio.output_device);
  }
  assert.equal((await doc()).revision,revisionBeforeRouting,"audio routing cannot change project revision");
  const fixture = midi([
    0,
    255,
    81,
    3,
    10,
    44,
    43,
    0,
    255,
    88,
    4,
    3,
    2,
    24,
    8,
    0,
    255,
    3,
    4,
    84,
    101,
    115,
    116,
    0,
    178,
    64,
    127,
    0,
    146,
    60,
    73,
    ...vlq(960),
    130,
    60,
    0,
    0,
    255,
    47,
    0,
  ]);
  const imported = await unwrap({
    method: "project.import_midi",
    source: "test",
    file_name: "fixture.mid",
    data_base64: fixture,
  });
  const p = imported.ui_snapshot.project;
  assert.ok(Math.abs(p.transport.tempo - 90) < 0.001);
  assert.equal(p.time_signatures[0].numerator, 3);
  assert.equal(p.clips[0].notes[0].velocity, 73);
  assert.equal(p.clips[0].notes[0].channel, 3);
  assert.equal(p.tracks[0].name, "Test");
  assert.equal(p.tracks[0].midi_events.length, 1);
  const exported = Buffer.from(
    (await unwrap({ method: "project.export_midi" })).data_base64,
    "base64",
  );
  assert.ok(exported.includes(Buffer.from([255, 81, 3, 10, 44, 43])));
  assert.ok(exported.includes(Buffer.from([146, 60, 73])));
  assert.ok(exported.includes(Buffer.from([178, 64, 127])));
  const before = await doc();
  const beforeTiming = (await unwrap({method:"project.export_json"})).project;
  const changing = midi([
    0,
    255,
    81,
    3,
    7,
    161,
    32,
    ...vlq(960),
    255,
    81,
    3,
    10,
    44,
    43,
    0,
    144,
    60,
    90,
    120,
    128,
    60,
    0,
    0,
    255,
    47,
    0,
  ]);
  const changed = await unwrap({
    method: "project.import_midi",
    source: "test",
    data_base64: changing,
  });
  assert.equal(changed.ui_snapshot.project.tempo_map.length,2);
  assert.equal(changed.ui_snapshot.project.tempo_map[1].start_beats,1);
  const midiRoundTrip = (await unwrap({method:"project.export_midi"})).data_base64;
  const reread = await unwrap({method:"project.import_midi",source:"test",data_base64:midiRoundTrip});
  assert.deepEqual(reread.ui_snapshot.project.tempo_map,changed.ui_snapshot.project.tempo_map);
  await unwrap({method:"edit.mode",source:"user",mode:"manual"});
  const tempo_map = [{start_beats:0,bpm:120},{start_beats:8,bpm:60}];
  const time_signatures = [{start_beats:0,numerator:4,denominator:4},{start_beats:8,numerator:6,denominator:8}];
  const preMap = await doc();
  assert.equal((await user("song.set_structure",{time_signatures:[time_signatures[0],{...time_signatures[1],start_beats:6}]},call)).ok,false);
  assert.deepEqual(await doc(),preMap);
  await user("song.set_structure",{tempo_map,time_signatures});
  const mapped = (await unwrap({method:"project.export_json"})).project;
  assert.deepEqual(mapped.tempo_map,tempo_map);
  assert.deepEqual(mapped.time_signatures,time_signatures);
  assert.equal(mapped.format_version,3);
  const target = path.join(directory,"tempo-map.wav");
  let timingRender = await unwrap({method:"project.render_wav",output_path:target,
    sample_rate:22050,bit_depth:16,start_beats:0,end_beats:14,tail_seconds:0});
  for (let i=0;!timingRender.complete && i<200;++i) {
    await new Promise(resolve=>setTimeout(resolve,25));
    timingRender=await unwrap({method:"render.status",job_id:timingRender.job_id});
  }
  assert.equal(timingRender.success,true,timingRender.error);
  const timingWav = await readFile(target), dataHead = timingWav.indexOf("data");
  assert.ok(dataHead>0);
  assert.equal(timingWav.readUInt32LE(dataHead+4),10*22050*4);
  await unwrap({method:"history.undo"});
  assert.deepEqual((await doc()).song,preMap.song);
  await unwrap({method:"project.import_json",source:"test",project:mapped});
  assert.deepEqual((await doc()).song.time_signatures,time_signatures);
  await unwrap({method:"project.import_json",source:"test",project:beforeTiming});
  assert.deepEqual((await doc()).song,before.song);
  await unwrap({ method: "edit.mode", source: "user", mode: "manual" });
  const sections = [
    { id: "intro", name: "Intro", start_beats: 0, duration_beats: 3 },
    { id: "interlude", name: "Guitar only", start_beats: 6, duration_beats: 6 },
  ];
  await user("song.set_structure", { sections });
  let d = await doc();
  assert.deepEqual(d.song.sections, sections);
  await unwrap({ method: "history.undo" });
  assert.deepEqual((await doc()).song.sections, []);
  await unwrap({ method: "history.redo" });
  assert.deepEqual((await doc()).song.sections, sections);
  const saved = await unwrap({ method: "project.export_json" });
  assert.equal(saved.project.format_version, 2);
  await unwrap({
    method: "project.import_json",
    source: "test",
    project: saved.project,
  });
  assert.deepEqual((await doc()).song.sections, sections);
  const old = structuredClone(saved.project);
  delete old.format_version;
  await unwrap({ method: "project.import_json", source: "test", project: old });
  assert.deepEqual(
    (await doc()).song.sections,
    [],
    "do not migrate old synthetic sections",
  );
  await unwrap({
    method: "project.import_json",
    source: "test",
    project: saved.project,
  });
  await unwrap({ method: "edit.mode", source: "user", mode: "ai" });
  d = await doc();
  await unwrap({
    method: "document.edit",
    project_id: d.project_id,
    expected_revision: d.revision,
    edit_epoch: d.edit_epoch,
    request_id: randomUUID(),
    changes: [
      {
        op: "upsert",
        target: "sections",
        items: [{ id: "interlude", name: "Solo" }],
      },
    ],
  });
  assert.equal((await doc()).song.sections[1].name, "Solo");
  d = await doc();
  const edit = (changes) =>
    unwrap({
      method: "document.edit",
      project_id: d.project_id,
      expected_revision: d.revision,
      edit_epoch: d.edit_epoch,
      request_id: randomUUID(),
      reason: "Verify effects",
      changes,
    });
  await edit([
    {
      op: "upsert",
      target: "tracks",
      items: [
        {
          id: p.tracks[0].track_id,
          effects: {
            eq: { enabled: true, low_gain_db: 2 },
            delay: { enabled: true, mix: 0.12 },
          },
        },
      ],
    },
  ]);
  d = await doc();
  await edit([
    {
      op: "upsert",
      target: "tracks",
      items: [{ id: p.tracks[0].track_id, effects: { delay: { mix: 0.18 } } }],
    },
  ]);
  d = await doc();
  assert.equal(d.song.tracks[0].effects.eq.low_gain_db, 2);
  assert.equal(d.song.tracks[0].effects.delay.enabled, true);
  assert.ok(Math.abs(d.song.tracks[0].effects.delay.mix - 0.18) < 0.001);
  const invalidEffect = await call({
    method: "document.edit",
    project_id: d.project_id,
    expected_revision: d.revision,
    edit_epoch: d.edit_epoch,
    request_id: randomUUID(),
    changes: [
      {
        op: "upsert",
        target: "tracks",
        items: [{ id: p.tracks[0].track_id, effects: { delay: { mix: 1.5 } } }],
      },
    ],
  });
  assert.equal(invalidEffect.ok, false);
  assert.deepEqual(await doc(), d);
  const prior = await doc();
  const bad = await call({
    method: "document.edit",
    project_id: prior.project_id,
    expected_revision: prior.revision,
    edit_epoch: prior.edit_epoch,
    request_id: randomUUID(),
    changes: [
      {
        op: "upsert",
        target: "sections",
        items: [
          { id: "overlap", name: "Bad", start_beats: 1, duration_beats: 4 },
        ],
      },
    ],
  });
  assert.equal(bad.ok, false);
  assert.deepEqual(await doc(), prior);
  assert.equal(
    (
      await call({
        method: "notes.audition",
        track_id: p.tracks[0].track_id,
        pitch: 60,
      })
    ).ok,
    false,
  );
  await unwrap({ method: "edit.mode", source: "user", mode: "manual" });
  const unchanged = await doc();
  await unwrap({
    method: "notes.audition",
    track_id: p.tracks[0].track_id,
    pitch: 64,
  });
  const telemetry = await unwrap({ method: "audio.telemetry" });
  assert.equal(telemetry.schema, "reidom-audio-telemetry/v1");
  assert.deepEqual(
    await doc(),
    unchanged,
    "audition and meters must not change project/revision",
  );
  const output = path.join(directory, "long.wav");
  let job = await unwrap({
    method: "project.render_wav",
    output_path: output,
    sample_rate: 22050,
    bit_depth: 16,
    start_beats: 0,
    end_beats: 906,
    tail_seconds: 0,
  });
  const health = await unwrap({ method: "engine.health" });
  assert.equal(health.engine, "juce");
  const deadline = Date.now() + 120000;
  while (!job.complete) {
    if (Date.now() > deadline) throw new Error("render timeout");
    await new Promise((r) => setTimeout(r, 50));
    job = await unwrap({ method: "render.status", job_id: job.job_id });
  }
  assert.equal(job.success, true, job.error);
  const bytes = await stat(output);
  assert.ok(
    bytes.size > 600 * 22050 * 4,
    "long export must exceed ten minutes without truncation",
  );
  const file = await open(output, "r"),
    header = Buffer.alloc(4096);
  await file.read(header);
  await file.close();
  const fmt = header.indexOf(Buffer.from("fmt "));
  assert.equal(header.toString("ascii", 0, 4), "RIFF");
  assert.ok(fmt >= 12);
  assert.equal(header.readUInt32LE(fmt + 12), 22050);
  assert.equal(header.readUInt16LE(fmt + 22), 16);
  const data = header.indexOf(Buffer.from("data"));
  assert.ok(data >= 12);
  let energy = 0;
  for (let i = data + 8; i + 1 < header.length; i += 2)
    energy += Math.abs(header.readInt16LE(i));
  assert.ok(energy > 100, "export must contain actual audio");
  const lateCancel = await unwrap({
    method: "render.cancel",
    job_id: job.job_id,
  });
  assert.equal(lateCancel.cancelled, false);
  assert.equal(lateCancel.success, true);
  const protectedPath = path.join(directory, "protected.wav");
  await writeFile(protectedPath, "keep-original");
  const cancellation = await unwrap({
    method: "project.render_wav",
    output_path: protectedPath,
    sample_rate: 96000,
    bit_depth: 24,
    end_beats: 6000,
  });
  await unwrap({ method: "render.cancel", job_id: cancellation.job_id });
  while (
    !(await unwrap({ method: "render.status", job_id: cancellation.job_id }))
      .complete
  )
    await new Promise((r) => setTimeout(r, 30));
  assert.equal(await readFile(protectedPath, "utf8"), "keep-original");
  assert.equal(
    (
      await call({
        method: "project.render_wav",
        output_path: output,
        sample_rate: 96000,
        bit_depth: 24,
        end_beats: 100000,
      })
    ).ok,
    false,
    "reject RIFF overflow instead of truncation",
  );
  const notesBefore = (await doc()).song.clips;
  await user("song.set_structure", { numerator: 6, denominator: 8 });
  await user("transport.set_state", {
    position: "002.6.3",
    playing: false,
  });
  const positioned = await unwrap({ method: "snapshot.get" });
  assert.equal(positioned.ui_snapshot.project.transport.position, "002.6.3");
  assert.deepEqual(
    (await doc()).song.clips,
    notesBefore,
    "signature changes do not stretch music",
  );
  const beforeAlignment = await doc();
  const preview = {method:"instrument.audition",project_id:beforeAlignment.project_id,edit_epoch:beforeAlignment.edit_epoch,instrument:"piano"};
  const stalePreview = await call({...preview, edit_epoch:preview.edit_epoch-1});
  assert.equal(stalePreview.error.code,"preview_context_changed");
  const invalidPreview = await call({...preview, instrument:"unknown"});
  assert.equal(invalidPreview.error.code,"invalid_instrument");
  assert.deepEqual(await doc(),beforeAlignment);
  const clipToPaste = beforeAlignment.song.clips[0];
  const paste = {clip_id:clipToPaste.id, notes:[{pitch:65,velocity:72,channel:3,start_beats:clipToPaste.start_beats,duration_beats:0.125}]};
  await user("notes.paste",paste);
  const pasted = (await doc()).song.clips.find(clip=>clip.id===clipToPaste.id);
  assert.equal(pasted.notes.length,clipToPaste.notes.length+1);
  assert.equal(pasted.notes.at(-1).channel,3);
  await unwrap({method:"history.undo"});
  assert.deepEqual((await doc()).song.clips,beforeAlignment.song.clips);
  const groupPaste = [
    { track_id: clipToPaste.track_id, name: "Clipboard A", start_beats: 24, duration_beats: 4,
      notes: [{ pitch: 65, velocity: 72, channel: 3, start_beats: 23, duration_beats: 0.5 }] },
    { track_id: clipToPaste.track_id, name: "Clipboard B", start_beats: 28, duration_beats: 2, notes: [
      { pitch: 1, velocity: 70, channel: 3, start_beats: 28.25, duration_beats: 0.5 },
      { pitch: 3, velocity: 60, channel: 3, start_beats: 28.75, duration_beats: 0.25 },
    ] },
  ];
  const beforeInvalidPaste = await doc();
  const invalidPaste = await user("clips.paste", {
    clips: [groupPaste[0], {...groupPaste[1], track_id:"missing"}],
  }, call);
  assert.equal(invalidPaste.ok,false);
  assert.deepEqual(await doc(),beforeInvalidPaste,"invalid group cannot partially paste");
  await user("clips.paste",{clips:groupPaste});
  const afterGroupPaste = (await doc()).song.clips.slice(-2);
  assert.deepEqual(afterGroupPaste.map(({id,notes,...clip})=>({
    ...clip, notes: notes.map(({id,...note})=>note),
  })),groupPaste);
  assert.notEqual(afterGroupPaste[0].id,clipToPaste.id);
  const partialOverwrite = {...groupPaste[0],start_beats:25,duration_beats:3,notes:[]};
  assert.equal((await user("clips.paste",{ overwrite:true, clips:[partialOverwrite] },call)).ok,false);
  assert.deepEqual((await doc()).song.clips.slice(-2),afterGroupPaste);
  await user("clips.paste",{overwrite:true,clips:[{...groupPaste[0],name:"Replacement",notes:[]}]});
  const overwritten = (await doc()).song.clips;
  assert.ok(!overwritten.some(clip=>clip.id===afterGroupPaste[0].id));
  assert.ok(overwritten.some(clip=>clip.id===afterGroupPaste[1].id));
  assert.equal(overwritten.at(-1).name,"Replacement");
  await unwrap({method:"history.undo"});
  assert.deepEqual((await doc()).song.clips.slice(-2),afterGroupPaste);
  assert.ok(clipToPaste.notes.every(note=>note.id!==afterGroupPaste[0].notes[0].id));
  const editableClip = afterGroupPaste[1];
  const noteIds = editableClip.notes.map(note=>note.id);
  const readEditedNotes = async () => (await doc()).song.clips.find(clip=>clip.id===editableClip.id).notes;
  const outOfBoundsNote = await user("notes.add",{
    clip_id:editableClip.id, pitch:72, start_beats:29.75, duration_beats:1,
  }, call);
  assert.equal(outOfBoundsNote.ok,false);
  const staleMove = await user("notes.move",{note_ids:[noteIds[0],"missing"],delta_beats:1},call);
  assert.equal(staleMove.ok,false);
  assert.deepEqual(await readEditedNotes(),editableClip.notes);
  await user("notes.move",{note_ids:noteIds,delta_beats:-5,delta_pitch:-12});
  const shifted = await readEditedNotes();
  assert.deepEqual(shifted.map(note=>[note.start_beats,note.pitch]),[[28,0],[28.5,2]]);
  await user("notes.resize",{note_ids:noteIds,delta_beats:-5});
  assert.deepEqual((await readEditedNotes()).map(note=>note.duration_beats),[0.28125,0.03125]);
  await unwrap({method:"history.undo"});
  assert.deepEqual(await readEditedNotes(),shifted);
  await unwrap({method:"history.undo"});
  assert.deepEqual(await readEditedNotes(),editableClip.notes);
  const timings = [
    { note_id:noteIds[0], start_beats:28.125, duration_beats:0.25, velocity:76 },
    { note_id:noteIds[1], start_beats:28.375, duration_beats:0.375, velocity:62 },
  ];
  const otherClipNote = afterGroupPaste[0].notes[0];
  for (const edits of [
    [timings[0], {...timings[1], note_id:otherClipNote.id}],
    [timings[0], {...timings[1], note_id:noteIds[0]}],
    [timings[0], {...timings[1], start_beats:29.875, duration_beats:0.5}],
  ]) {
    const rejected = await user("notes.batch_update",{clip_id:editableClip.id,edits},call);
    assert.equal(rejected.ok,false);
    assert.deepEqual(await readEditedNotes(),editableClip.notes,"invalid chord transaction must not partially apply");
  }
  await user("notes.batch_update",{clip_id:editableClip.id,edits:timings});
  const expected = editableClip.notes.map((note,index) => {
    const {note_id,...values} = timings[index];
    return {...note,...values};
  });
  assert.deepEqual(await readEditedNotes(),expected,"batch replaces timing but preserves ID, pitch and channel");
  assert.deepEqual((await doc()).song.clips.at(-2).notes,[otherClipNote]);
  await unwrap({method:"history.undo"});
  assert.deepEqual((await doc()).song.clips.slice(-2),afterGroupPaste,"one undo restores all selected notes");
  await user("notes.batch_update", {
    clip_id:editableClip.id,
    edits:[{...timings[0],pitch:71}],
    additions:[{start_beats:28.5,duration_beats:0.25,pitch:64,velocity:73,channel:3}],
  });
  const revoiced = await readEditedNotes();
  assert.equal(revoiced[0].pitch,71);
  assert.equal(revoiced[0].channel,editableClip.notes[0].channel);
  assert.deepEqual(revoiced[1],editableClip.notes[1]);
  assert.deepEqual(revoiced[2],{...revoiced[2],start_beats:28.5,duration_beats:0.25,pitch:64,velocity:73,channel:3});
  assert.notEqual(revoiced[2].id,revoiced[0].id);
  await unwrap({method:"history.undo"});
  assert.deepEqual(await readEditedNotes(),editableClip.notes);
  const groupIds = afterGroupPaste.map(clip=>clip.id);
  await user("clips.move",{clip_ids:groupIds,delta_beats:-50});
  const moved = (await doc()).song.clips.slice(-2);
  assert.deepEqual(moved.map(clip=>clip.start_beats),[1,5]);
  assert.equal(moved[0].notes[0].start_beats,0);
  assert.equal(moved[0].notes[0].duration_beats,0.5);
  await unwrap({method:"history.undo"});
  assert.deepEqual((await doc()).song.clips.slice(-2),afterGroupPaste);
  await user("tracks.add",{name:"Move destination A",instrument:"piano",start_beats:0,duration_beats:4});
  const firstDestination = (await doc()).song.tracks.at(-1).id;
  await user("tracks.add",{name:"Move destination B",instrument:"piano",start_beats:0,duration_beats:4});
  const secondDestination = (await doc()).song.tracks.at(-1).id;
  await user("clips.move",{clip_ids:[groupIds[1]],target_track_id:firstDestination,delta_beats:0});
  const beforeCross = await doc();
  const firstSourceLane = beforeCross.song.tracks.findIndex(track=>track.id===groupPaste[0].track_id);
  const crossOneLane = beforeCross.song.tracks[firstSourceLane+1].id;
  const crossPayload = {clip_ids:groupIds,anchor_clip_id:groupIds[1],target_track_id:secondDestination,delta_beats:0.5};
  for (const payload of [
    {...crossPayload,anchor_clip_id:clipToPaste.id},
    {...crossPayload,anchor_clip_id:groupIds[0]},
    {...crossPayload,target_track_id:"missing"},
  ]) {
    assert.equal((await user("clips.move",payload,call)).ok,false);
    assert.deepEqual((await doc()).song.clips,beforeCross.song.clips,"invalid destination does not move any clip");
  }
  await user("clips.move",crossPayload);
  const readGroup = project => groupIds.map(id=>project.song.clips.find(clip=>clip.id===id));
  const crossed = readGroup(await doc());
  assert.deepEqual(crossed.map(clip=>clip.track_id),[crossOneLane,secondDestination]);
  assert.deepEqual(crossed.map(clip=>clip.start_beats),[24.5,28.5]);
  assert.deepEqual(crossed[0].notes,[{...afterGroupPaste[0].notes[0],start_beats:23.5}]);
  assert.deepEqual(crossed.map(clip=>clip.duration_beats),[4,2]);
  await unwrap({method:"history.undo"});
  assert.deepEqual((await doc()).song.clips,beforeCross.song.clips,"one undo restores both lanes and note timing");
  for (let i=0;i<3;i++) await unwrap({method:"history.undo"});
  assert.deepEqual((await doc()).song.clips.slice(-2),afterGroupPaste);
  await unwrap({method:"history.undo"});
  assert.deepEqual((await doc()).song.clips,beforeAlignment.song.clips,"one undo removes the entire pasted group");
  await user("song.set_structure",{key_signature:"A minor"});
  const keyed = await doc();
  assert.equal(keyed.song.key_signature,"A minor");
  assert.deepEqual(keyed.song.clips,beforeAlignment.song.clips);
  await unwrap({method:"history.undo"});
  assert.equal((await doc()).song.key_signature,beforeAlignment.song.key_signature);
  const beforeMix = await doc();
  const mixTrack = beforeMix.song.tracks[0];
  const readMix = async () => (await doc()).song.tracks.find(track=>track.id===mixTrack.id);
  const badRoute = await user("routes.set_state",{
    track_id:mixTrack.id, state:{ pan:0.35, mute:"false" },
  },call);
  assert.equal(badRoute.ok,false);
  const badEffect = await user("effects.set_state",{
    track_id:mixTrack.id, effect:"eq", enabled:true, parameters:{ low_gain_db:-1.5, mix:0.2 },
  },call);
  assert.equal(badEffect.ok,false);
  assert.deepEqual(await readMix(),mixTrack,"invalid control updates do not partially apply");
  await user("routes.set_state",{track_id:mixTrack.id,state:{volume:0.5,pan:-0.25,mute:true,solo:true}});
  const mixed = await readMix();
  assert.equal(mixed.volume,0.5);
  assert.equal(mixed.pan,-0.25);
  assert.equal(mixed.mute,true);
  assert.equal(mixed.solo,true);
  assert.deepEqual((await doc()).song.master,beforeMix.song.master);
  await user("effects.set_state",{
    track_id:mixTrack.id, effect:"eq", enabled:true, parameters:{low_gain_db:-1.5,mid_gain_db:0,high_gain_db:3},
  });
  assert.deepEqual((await readMix()).effects.eq,{ enabled:true, low_gain_db:-1.5, mid_gain_db:0, high_gain_db:3 });
  await unwrap({method:"history.undo"});
  assert.deepEqual(await readMix(),mixed,"undo restores a preset as one operation");
  await unwrap({method:"history.undo"});
  assert.deepEqual((await doc()).song.tracks,beforeMix.song.tracks);
  const beforeMaster=(await doc()).song.master;
  await user("master.set_state",{volume:0.4,mute:true});
  assert.deepEqual((await doc()).song.master,{volume:0.4,mute:true});
  await unwrap({method:"history.undo"});assert.deepEqual((await doc()).song.master,beforeMaster);
  const light=await unwrap({method:"transport.state"});
  assert.equal(light.project_id,(await doc()).project_id);
  assert.ok(JSON.stringify(light).length<4096);assert.equal("tracks" in light,false);
  const changedExport=await call({method:"project.render_wav",output_path:output,expected_project_id:"different-project"});
  assert.equal(changedExport.error.code,"render_project_changed");
  const invalidMaster=await call({method:"command.apply",command:{schema:"reidom-command/v2",project_id:light.project_id,base_revision:light.revision,source:"user",command_id:randomUUID(),idempotency_key:randomUUID(),type:"master.set_state",payload:{volume:true}}});
  assert.equal(invalidMaster.ok,false);
  const fade = {start_beats:0,end_beats:0.5,direction:"in"};
  await user("routes.set_state",{track_id:mixTrack.id,state:{gain_fades:[fade]}});
  assert.deepEqual((await readMix()).gain_fades,[fade]);
  const invalidFade = await user("routes.set_state",{track_id:mixTrack.id,state:{
    volume:0.1, gain_fades:[fade,{start_beats:0.25,end_beats:1,direction:"out"}],
  }},call);
  assert.equal(invalidFade.ok,false);
  assert.equal((await readMix()).volume,mixTrack.volume);
  const serialized = (await unwrap({method:"project.export_json"})).project;
  const savedBeforeBadImport = await doc();
  const firstSavedClip = serialized.clips[0];
  const populatedClip = serialized.clips.find(clip=>clip.notes.length);
  for (const corrupt of [
    {...serialized,tracks:[...serialized.tracks,serialized.tracks[0]]},
    {...serialized,clips:[...serialized.clips,firstSavedClip]},
    {...serialized,clips:[{...firstSavedClip,track_id:"missing"}]},
    {...serialized,clips:[{...populatedClip,notes:[populatedClip.notes[0],populatedClip.notes[0]]}]},
  ]) {
    const rejected = await call({method:"project.import_json",source:"test",project:corrupt});
    assert.equal(rejected.ok,false);
    assert.deepEqual(await doc(),savedBeforeBadImport,"invalid data cannot replace the open project");
  }
  const reopened = await unwrap({method:"project.import_json",source:"test",project:serialized});
  assert.deepEqual(reopened.ui_snapshot.project.tracks.find(track=>track.track_id===mixTrack.id).gain_fades,[fade]);
  assert.equal((await call({method:"history.undo"})).ok,false,"reopening must not access the previous session's undo stack");
  const a = await unwrap({method:"project.new", name:"Same name"});
  const b = await unwrap({method:"project.new", name:"Same name"});
  assert.notEqual(a.project_id,b.project_id);
  assert.equal((await call({method:"history.undo"})).ok,false);
  assert.equal((await doc()).project_id,b.project_id);
  const sectionFixture = {
    ...serialized, project_id:"section-copy-fixture", time_signatures:[{numerator:4,denominator:4,start_beats:0}],
    tempo_map:[{start_beats:0,bpm:120}], transport:{tempo:120}, tracks:[
      {track_id:"bass",name:"Bass",instrument_ref:"bass"},
      {track_id:"guitar",name:"Guitar",instrument_ref:"guitar"},
    ],
    sections:[{id:"chorus",name:"Chorus",start_beats:4,duration_beats:4}],markers:[],
    chords:[{id:"c",name:"Dm7",start_beats:4,duration_beats:4}],
    clips:[
      {clip_id:"bass-clip",track_id:"bass",name:"Bass",start_beats:2,duration_beats:7,notes:[
        {note_id:"bass-before",start_beats:3,duration_beats:2,pitch:42,velocity:74,channel:2},
        {note_id:"bass-after",start_beats:7,duration_beats:2,pitch:45,velocity:78,channel:2},
      ]},
      {clip_id:"guitar-clip",track_id:"guitar",name:"Late guitar",start_beats:8,duration_beats:4,notes:[
        {note_id:"guitar-late",start_beats:8,duration_beats:1,pitch:60,velocity:80,channel:1},
      ]},
    ],
  };
  await unwrap({method:"project.import_json",source:"test",project:sectionFixture});
  const beforeSection = await doc();
  assert.equal((await user("song.duplicate_section",{section_id:"chorus",copies:0},call)).ok,false);
  assert.deepEqual(await doc(),beforeSection);
  await user("song.duplicate_section",{section_id:"chorus",copies:2});
  const afterSection = await doc();
  assert.deepEqual(afterSection.song.sections.map(item=>item.start_beats),[4,12,16]);
  assert.deepEqual(afterSection.song.chords.map(item=>[item.name,item.start_beats]),[["Dm7",4],["Dm7",12],["Dm7",16]]);
  assert.deepEqual(afterSection.song.clips.slice(-2).map(clip=>[clip.track_id,clip.start_beats,clip.duration_beats]),[["bass",12,4],["bass",16,4]]);
  assert.deepEqual(afterSection.song.clips.at(-2).notes.map(note=>[note.start_beats,note.duration_beats,note.channel]),[[12,1,2],[15,1,2]]);
  assert.notEqual(afterSection.song.clips.at(-2).notes[0].id,"bass-before");
  assert.deepEqual(afterSection.song.clips.slice(0,2),beforeSection.song.clips);
  await unwrap({method:"history.undo"});
  assert.deepEqual((await doc()).song,beforeSection.song);
  const exact = await user("transport.set_state",{position_beats:4.03125});
  assert.equal(exact.snapshot.ui_snapshot.project.transport.position_beats,4.03125);
  assert.equal((await call({method:"transport.state"})).result.beat,4.03125);
  const unchangedRevision = (await doc()).revision;
  assert.equal((await user("transport.set_state",{position_beats:true},call)).ok,false);
  assert.equal((await doc()).revision,unchangedRevision);
  const beforeAdd = await doc();
  await user("tracks.add",{name:"Bass enters at bar 9",instrument:"bass",create_clip:false});
  const withTrack = await doc();
  const bassTrack = withTrack.song.tracks.at(-1);
  assert.equal(bassTrack.name,"Bass enters at bar 9");
  assert.deepEqual(withTrack.song.clips,beforeAdd.song.clips,"adding a track does not place a clip when explicitly disabled");
  await user("clips.create",{track_id:bassTrack.id,name:"Bass entry",start_beats:32,duration_beats:4});
  const bassEntry = (await doc()).song.clips.at(-1);
  assert.deepEqual([bassEntry.track_id,bassEntry.start_beats,bassEntry.duration_beats],[bassTrack.id,32,4]);
  await unwrap({method:"history.undo"});
  await unwrap({method:"history.undo"});
  assert.deepEqual((await doc()).song,beforeAdd.song);
  await unwrap({method:"edit.mode",source:"user",mode:"ai"});
  const chordSource = await doc();
  const chordPatch = {id:"next-chord",name:"G7",start_beats:8,duration_beats:4};
  await unwrap({method:"document.edit",project_id:chordSource.project_id,expected_revision:chordSource.revision,
    edit_epoch:chordSource.edit_epoch,request_id:randomUUID(),
    changes:[{op:"upsert",target:"chords",items:[chordPatch]}]});
  const aiChords = await doc();
  assert.deepEqual(aiChords.song.chords,[...beforeSection.song.chords,chordPatch]);
  assert.deepEqual(aiChords.song.clips,beforeSection.song.clips,"reference labels do not rewrite any MIDI notes");
  const chordFile = (await unwrap({method:"project.export_json"})).project;
  const chordReload = await unwrap({method:"project.import_json",source:"test",project:chordFile});
  assert.deepEqual(chordReload.ui_snapshot.project.chords,aiChords.song.chords);
  console.log(
    "PASS: MIDI velocity/channel/tempo/signature/CC preservation; truthful sections, migration, AI validation, undo; side-effect-free audition/meters; >10 min streaming WAV, live health and cancellation preserve existing file.",
  );
} finally {
  await call({ method: "engine.shutdown" }).catch(() => {});
  process.kill();
}
