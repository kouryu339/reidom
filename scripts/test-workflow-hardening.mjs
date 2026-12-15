import assert from "node:assert/strict";
import {
  createCommandQueue,
  acceptsSnapshot,
} from "../apps/studio-web/src/shared/command-queue.js";
import {
  signatureUnits,
  positionAtBeat,
  beatAtPosition,
} from "../apps/studio-web/src/shared/musical-time.js";
import {
  upsertStructure,
  markerAtDirection,
} from "../apps/studio-web/src/features/arrangement/structure-model.js";
import { createAuxiliaryViews } from "../apps/studio-web/src/features/workspace/auxiliary-views.js";

let identity = ["song-a", 1],
  revision = 0;
const queue = createCommandQueue(() => identity);
const events = [];
let release;
const gate = new Promise((resolve) => {
  release = resolve;
});
const first = queue.run(async () => {
  events.push(["first", revision]);
  await gate;
  revision++;
});
const second = queue.run(async () => {
  events.push(["second", revision]);
  revision++;
});
assert.equal(queue.busy, true);
await Promise.resolve();
assert.deepEqual(events, [["first", 0]]);
release();
await Promise.all([first, second]);
await queue.idle();
assert.deepEqual(events, [
  ["first", 0],
  ["second", 1],
]);
assert.equal(queue.busy, false);
await assert.rejects(
  queue.run(() => {
    throw new Error("rejected");
  }),
  /rejected/,
);
assert.equal(await queue.run(() => "still works"), "still works");
const stale = queue.run(() => assert.fail("stale task must not execute"));
identity = ["song-a", 2];
await assert.rejects(stale, /模式已改变/);
assert.equal(await queue.run(() => "new epoch"), "new epoch");
const otherProject = queue.run(() =>
  assert.fail("old project must not execute"),
);
identity = ["song-b", 2];
await assert.rejects(otherProject, /项目或编辑模式/);

const current = {
  project_id: "song-a",
  revision: 8,
  editing: { edit_epoch: 3 },
};
assert.equal(acceptsSnapshot(current, { ...current, revision: 9 }), true);
assert.equal(acceptsSnapshot(current, { ...current, revision: 7 }), false);
assert.equal(
  acceptsSnapshot(current, { ...current, editing: { edit_epoch: 2 } }),
  false,
);
assert.equal(
  acceptsSnapshot(current, { ...current, project_id: "song-b" }),
  false,
);
assert.equal(acceptsSnapshot(current, null), false);

let positions = 0;
for (const denominator of [1, 2, 4, 8, 16, 32])
  for (const numerator of [1, 3, 4, 6, 7, 32]) {
    const signature = { numerator, denominator },
      units = signatureUnits(signature);
    for (const bar of [0, 1, 23])
      for (const pulse of [0, numerator - 1])
        for (const subdivision of [0, 1, 2, 3]) {
          const beat = bar * units.bar + (pulse + subdivision / 4) * units.beat;
          assert.ok(
            Math.abs(
              beatAtPosition(positionAtBeat(beat, signature), signature) - beat,
            ) < 1e-8,
          );
          positions++;
        }
  }
assert.equal(beatAtPosition("bad.value"), 0);

const section = {
  id: "intro",
  name: "前奏",
  start_beats: 0,
  duration_beats: 4,
};
const source = [section];
const added = upsertStructure(
  source,
  { id: "solo", name: "间奏", start_beats: 8, duration_beats: 4 },
  true,
);
assert.equal(source.length, 1);
assert.equal(added.length, 2);
assert.equal(source[0], section);
assert.equal(
  upsertStructure(added, { ...section, duration_beats: 8 }, true)[0]
    .duration_beats,
  8,
);
assert.throws(
  () => upsertStructure(added, { ...section, duration_beats: 9 }, true),
  /重叠/,
);
assert.throws(
  () => upsertStructure(source, { ...section, name: "  " }, true),
  /名称/,
);
assert.throws(
  () => upsertStructure(source, { ...section, start_beats: Infinity }, true),
  /开始位置/,
);
assert.throws(
  () => upsertStructure(source, { ...section, duration_beats: 0 }, true),
  /长度/,
);
assert.throws(
  () =>
    upsertStructure(
      source,
      { ...section, start_beats: 100000, duration_beats: 1 },
      true,
    ),
  /长度/,
);
const markers = upsertStructure(
  [{ id: "late", name: "后段", start_beats: 12 }],
  { id: "early", name: "进入", start_beats: 4 },
  false,
);
assert.deepEqual(
  markers.map((marker) => marker.start_beats),
  [4, 12],
);
assert.equal(markerAtDirection(markers, 4, 1).id, "late");
assert.equal(markerAtDirection(markers, 12, -1).id, "early");
assert.equal(markerAtDirection(markers, 0, -1), undefined);
assert.deepEqual(
  markers.map((marker) => marker.start_beats),
  [4, 12],
);
await queue.idle();
const hiddenViews = createAuxiliaryViews({
  state: {},
  elements: {},
  model: {},
  helpers: {},
  actions: {},
  getters: {},
});
for (const render of Object.values(hiddenViews)) render();
const originalDocument = globalThis.document;
let renderedMetrics = [];
globalThis.document = {
  createElement: () => ({ innerHTML: "", className: "" }),
};
try {
  const views = createAuxiliaryViews({
    state: {},
    elements: {
      selectionDetails: {
        offsetParent: {},
        replaceChildren: (...nodes) => {
          renderedMetrics = nodes;
        },
      },
    },
    model: {},
    helpers: { escapeHtml: String, gridLabel: () => "1/16" },
    actions: {},
    getters: {
      selectedNoteIds: () => [],
      projectNotes: () => [],
      selectedProjectClips: () => [],
    },
  });
  views.renderSelectionDetails();
  assert.equal(renderedMetrics.length, 2);
} finally {
  globalThis.document = originalDocument;
}
console.log(
  `PASS: serialized commands, failure recovery, project/epoch guards, stale snapshots, ${positions} musical-time round trips, section validation and marker navigation`,
);
