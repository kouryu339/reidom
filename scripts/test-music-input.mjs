import { test } from "node:test";
import assert from "node:assert/strict";
import {
  captureReference, draftBar, makeDraft, materialLabel, musicMessage, referenceChanged,
} from "../apps/studio-web/src/features/assistant/music-material.js";
import { auditionWindow } from "../apps/studio-web/src/features/assistant/music-audition.js";
import { draftLayout, gridPoint } from "../apps/studio-web/src/features/assistant/music-grid.js";

export const project = {
  project_id: "music-fixture", name: "音乐素材测试", revision: 3,
  editing: { mode: "ai", edit_epoch: 2 },
  tempo_map: [{ start_beats: 0, bpm: 90 }, { start_beats: 6, bpm: 120 }],
  time_signatures: [{ start_beats: 0, numerator: 6, denominator: 8 }],
  tracks: [
    { track_id: "bass-track", instrument_ref: "bass", name: "贝斯", pan: 0, volume: .8 },
    { track_id: "drum-track", instrument_ref: "drums", name: "鼓组", pan: 0, volume: .8 },
    { track_id: "lead-track", instrument_ref: "lead", name: "合成器", pan: 0, volume: .8 },
  ],
  clips: [
    { clip_id: "bass-1", track_id: "bass-track", name: "贝斯前段", start_beats: 3, duration_beats: 3,
      notes: [{ note_id: "b1", pitch: 34, start_beats: 3.25, duration_beats: .75, velocity: 84 }] },
    { clip_id: "drum-1", track_id: "drum-track", name: "鼓组后段", start_beats: 9, duration_beats: 3,
      notes: [{ note_id: "d1", pitch: 36, start_beats: 9, duration_beats: .25, velocity: 110, channel: 10 }] },
    { clip_id: "lead-1", track_id: "lead-track", name: "合成器", start_beats: 6, duration_beats: 3, notes: [] },
  ],
  sections: [], markers: [], chords: [], selection: {},
  transport: { tempo: 90, metronome: false, playing: false, recording: false },
};

test("引用保留多个轨道、绝对落点、音源和段落间空拍", () => {
  const material = captureReference(project, { trackIds: ["bass-track", "drum-track"], clipIds: ["bass-1"] });
  assert.equal(materialLabel(material), "贝斯 + 鼓组 · 第 2–4 小节");
  assert.deepEqual(material.clips.map(clip => clip.start_beats), [3, 9]);
  assert.deepEqual(material.clips.map(clip => clip.notes[0].start_beats), [3.25, 9]);
  assert.deepEqual(material.tracks.map(track => track.instrument), ["bass", "drums"]);
  assert.equal(auditionWindow(material).length, 5);
  assert.equal(auditionWindow(material).seconds(9), 3.5);
});

test("范围只包含与选区相交的片段、保留边缘跨拍的原音符", () => {
  const material = captureReference(project, { trackIds: ["bass-track", "drum-track"],
    range: { start_beats: 3.5, end_beats: 6 } });
  assert.equal(materialLabel(material), "贝斯 + 鼓组 · 第 2 小节（部分）");
  assert.equal(material.clips.length, 1);
  assert.equal(material.clips[0].notes[0].start_beats, 3.25);
  assert.equal(auditionWindow(material).from, 3.5);
});

test("相关快照变化才要求刷新；拒绝无效或过大的引用", () => {
  const material = captureReference(project, { clipIds: ["bass-1"] });
  const changed = structuredClone(project);
  changed.revision++;
  changed.clips[1].name = "只改了鼓组";
  assert.equal(referenceChanged(material, changed), false);
  changed.clips[0].notes[0].velocity++;
  assert.equal(referenceChanged(material, changed), true);
  assert.equal(referenceChanged(material, { ...project, project_id: "another" }), true);
  assert.throws(() => captureReference(project, { clipIds: ["deleted"] }), /不存在/);
  changed.clips[0].notes = Array.from({ length: 513 }, () => changed.clips[0].notes[0]);
  assert.throws(() => captureReference(changed, { clipIds: ["bass-1"] }), /缩小/);
});

test("草稿按当前位置拍号与速度开窗，卷帘黑键比白键细", () => {
  const draft = makeDraft(project, 6);
  assert.equal(draft.tempo, 120);
  assert.equal(draftBar(draft), 3);
  const layout = draftLayout(draft, 900, 48);
  assert.equal(layout.duration, 6);
  assert.ok(layout.rows.find(row => row.black).height < layout.rows.find(row => !row.black).height);
  const c4 = layout.rows.find(row => row.pitch === 60);
  const point = gridPoint(layout, draft, layout.gutter + layout.pixels * 1.29, c4.y + 5);
  assert.equal(point.start, 1.25);
  assert.equal(point.row.id, 60);
});

test("聊天传实际 MIDI 数据和各自的拍点基准，纯节奏没有音高约束", () => {
  const draft = makeDraft(project);
  draft.instrument = "guitar";
  draft.preserve = { rhythm: true, pitch: true };
  draft.hits.push({ lane: "hit", start_beats: .25, duration_beats: .125, velocity: 115 });
  const reference = captureReference(project, { clipIds: ["drum-1"] });
  const message = musicMessage("和弦你配，放到间奏", [draft, reference]);
  assert.ok(message.startsWith("和弦你配，放到间奏"));
  const payload = JSON.parse(message.split("```json\n")[1].split("\n```")[0]);
  assert.equal(payload.materials[0].time_basis, "relative_quarter_beats");
  assert.deepEqual(payload.materials[0].preserve, { rhythm: true, pitch: false });
  assert.equal(payload.materials[0].hits[0].velocity, 115);
  assert.equal(payload.materials[1].time_basis, "absolute_quarter_beats");
  assert.equal(payload.materials[1].clips[0].notes[0].channel, 10);
  assert.equal(musicMessage("原文", []), "原文");
});
