import assert from "node:assert/strict";
import test from "node:test";
import { createProjectSaver } from "../apps/studio-web/src/features/project/project-saver.js";
import { createCommandQueue } from "../apps/studio-web/src/shared/command-queue.js";
import { createDesktopClose } from "../apps/studio-web/src/features/workspace/desktop-close.js";

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function closeFixture(overrides = {}) {
  const events = [];
  const close = createDesktopClose({
    blocked: () => false, setClosing: value => events.push(value),
    drainEdits: async () => {}, isRecording: () => false,
    saveProject: async () => { events.push("saved"); },
    destroy: async () => { events.push("destroyed"); },
    confirmDiscard: async () => { events.push("asked"); return false; },
    notify: {
      busy: name => events.push(name), info: name => events.push(name),
      error: name => events.push(name), clear: () => {},
    },
    ...overrides,
  });
  return { events, restart: action => close(null, action), close: () => close({ preventDefault: () => events.push("prevented") }) };
}

test("restart requires a successful save and shares the window close guard", async () => {
  const fail = closeFixture({saveProject: async () => { throw Error("disk"); }});
  await assert.rejects(fail.restart(assert.fail), /disk/);
  assert.ok(!fail.events.includes("asked"));
  assert.equal(await closeFixture({isRecording:()=>true}).restart(assert.fail), "closeRecording");
  const edit = deferred();
  const fixture = closeFixture({drainEdits:()=>edit.promise, drainTimeout:10});
  assert.equal(await fixture.restart(assert.fail), "closeEditTimeout");
  edit.resolve();
  const first = fixture.restart(() => fixture.events.push("restart"));
  assert.equal(await fixture.restart(assert.fail), "closeProjectBusy");
  await first;
  assert.deepEqual(fixture.events.slice(-3), ["saved","restart",false]);
});

test("timed-out close releases the editor without cancelling or advancing the edit queue", async () => {
  const edit = deferred();
  const queue = createCommandQueue(() => ["project", 1]);
  const first = queue.run(() => edit.promise);
  const { close, events } = closeFixture({ drainEdits: queue.idle, drainTimeout: 10 });
  await close();
  assert.equal(queue.busy, true);
  assert.deepEqual(events, ["prevented", true, "closeWaitingEdits", "closeEditTimeout", false]);
  const next = queue.run(() => "next edit");
  edit.resolve("committed");
  assert.equal(await first, "committed");
  assert.equal(await next, "next edit");
  await close();
  assert.deepEqual(events.slice(-4), ["closeSavingProject", "saved", "destroyed", false]);
});

test("a late save does not close the window or open a discard dialog", async () => {
  const save = deferred();
  const { close, events } = closeFixture({ saveProject: () => save.promise, saveTimeout: 10 });
  await Promise.all([close(), close()]);
  save.reject(new Error("late disk error"));
  await Promise.resolve();
  assert.deepEqual(events, [
    "prevented", true, "closeWaitingEdits", "prevented", "closeSavingProject", "closeSaveTimeout", false,
  ]);
});

test("a real save rejection asks before discarding; a destroy failure keeps the save guard", async () => {
  const failure = closeFixture({ saveProject: async () => { throw Error("disk"); } });
  await failure.close();
  assert.ok(failure.events.includes("asked"));
  assert.ok(!failure.events.includes("destroyed"));
  const failDestroy = closeFixture({ destroy: async () => { throw Error("window"); } });
  await failDestroy.close();
  assert.deepEqual(failDestroy.events.slice(-3), ["saved", "closeFailed", false]);
  await failDestroy.close();
  assert.equal(failDestroy.events.filter(event => event === "saved").length, 2);
});

test("closing during project switch or recording cannot discard the current session", async () => {
  const switching = closeFixture({ blocked: () => true });
  await switching.close();
  assert.deepEqual(switching.events, ["prevented", "closeProjectBusy"]);
  const recording = closeFixture({ isRecording: () => true });
  await recording.close();
  assert.deepEqual(recording.events, ["prevented", true, "closeWaitingEdits", "closeRecording", false]);
});

test("the same revision reuses an in-flight save while newer writes wait their turn", async () => {
  const gate = deferred(), statuses = [], jobs = [];
  let project = { project_id: "one", revision: 1 };
  const saver = createProjectSaver({
    getProject: () => project, onStatus: status => statuses.push([project.revision, status]),
    write: async options => { jobs.push(options.saveLibrary); if (jobs.length === 1) await gate.promise; },
  });
  const first = saver.save();
  assert.equal(first, saver.save());
  await Promise.resolve();
  project = { ...project, revision: 2 };
  const next = saver.save();
  assert.deepEqual(jobs, [true]);
  gate.resolve();
  await Promise.all([first, next]);
  assert.deepEqual(jobs, [true, true]);
  assert.deepEqual(statuses, [[1, "saving"], [2, "saving"], [2, "saved"]]);
});

test("a recovery-only write cannot satisfy a library save, and failures do not poison retries", async () => {
  const gate = deferred(), jobs = [];
  const project = { project_id: "one", revision: 1 };
  const saver = createProjectSaver({
    getProject: () => project, onStatus: () => {},
    write: async ({ saveLibrary }) => { jobs.push(saveLibrary); if (jobs.length === 1) await gate.promise; },
  });
  const recovery = saver.save({ saveLibrary: false });
  const reportFailure = assert.rejects(recovery, /disk/);
  const full = saver.save();
  assert.notEqual(full, recovery);
  gate.reject(new Error("disk"));
  await Promise.all([reportFailure, full]);
  assert.deepEqual(jobs, [false, true]);
});
