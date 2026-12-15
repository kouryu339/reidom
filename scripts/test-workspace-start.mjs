import assert from "node:assert/strict";
import { workspaceCommands, searchWorkspaceCommands } from "../apps/studio-web/src/features/workspace/command-palette.js";
import { createQuickStart, quickStartStage } from "../apps/studio-web/src/features/workspace/quick-start.js";
import { resolveEditorShortcut } from "../apps/studio-web/src/features/workspace/editor-shortcuts.js";
import { createProjectLibrary } from "../apps/studio-web/src/features/project/project-library.js";

const blank = { project_id:"song-a", tracks:[], clips:[] };
const session = { hasProject:true, manual:false, canEdit:false, busy:false };
const ids = options => workspaceCommands(options).map(command => command.id);
assert.deepEqual(ids({}),["new","recent","help"]);
assert.deepEqual(ids({ ...session,busy:true }),["help"]);
assert.ok(ids(session).includes("track"),"a blank project can explicitly enter manual work");
assert.deepEqual(searchWorkspaceCommands(workspaceCommands(session),"Codex").map(command => command.id),["music-draft"]);
assert.ok(!ids({...session,hasTracks:true,hasTrack:true}).includes("track"),"read-only projects never offer mutations");
const ready = workspaceCommands({...session,manual:true,canEdit:true,hasTracks:true,hasClips:true,hasSelectedClip:true,hasTrack:true,playing:true});
assert.deepEqual(searchWorkspaceCommands(ready,"midi clip").map(command => command.id),["clip"]);
assert.deepEqual(searchWorkspaceCommands(ready," 暂停  PLAY ").map(command => command.id),["play"]);
assert.equal(searchWorkspaceCommands(ready,"Ctrl+O")[0].id,"recent");
assert.deepEqual(resolveEditorShortcut({ key:"k",ctrlKey:true },"notes",false),{action:"commands"});
assert.deepEqual(resolveEditorShortcut({ key:"o",metaKey:true },"arrangement",false),{action:"open"});
assert.equal(quickStartStage({ project_id:"empty", tracks:[] }),"no-project");
assert.equal(quickStartStage(blank),"no-tracks");
assert.equal(quickStartStage({...blank,tracks:[{}]}),"arrangement");

class Element {
  children = [];
  selectors = new Map();
  attributes = new Map();
  events = new Map();
  dataset = {};
  value = "";
  hidden = false;
  querySelector(key) { return this.selectors.get(key); }
  querySelectorAll() { return []; }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  setAttribute(key,value) { this.attributes.set(key,value); }
  addEventListener(key,callback) { this.events.set(key, callback); }
  focus() { this.focused = true; }
  click() { this.onclick?.(); }
}
const root = new Element();
for (const key of ["input","[data-start-project]","[data-start-track]","h1","#empty-add-track","#empty-import-midi","[data-create-project]","[data-open-recent]"])
  root.selectors.set(key,new Element());
let project = blank, adds = 0, imports = 0, modeRequests = 0, allowMode = true, changeWhileEntering = false, release = null;
const quick = createQuickStart({
  root, getProject: () => project,
  enterManual: async () => {
    modeRequests++;
    if (release) await release;
    if (changeWhileEntering) project = {...blank,project_id:"song-b"};
    return allowMode;
  },
  addTrack: async () => { adds++; project = {...project,tracks:[{}]}; },
  importMidi: () => imports++, create: () => {}, openRecent: () => {},
});
quick.render();
assert.equal(root.hidden,false);
quick.focusFirstTrack();
assert.equal(root.querySelector("#empty-add-track").focused,true);
allowMode = false;
await quick.addFirstTrack();
assert.equal(adds,0);
assert.equal(root.querySelector("#empty-add-track").disabled,false);
allowMode = true;
changeWhileEntering = true;
await quick.addFirstTrack();
assert.equal(adds,0);
changeWhileEntering = false;
root.querySelector("#empty-import-midi").click();
project = blank;
root.querySelector("input").files = [{ name:"stale.mid" }];
root.querySelector("input").onchange();
assert.equal(imports,0);
let resume;
release = new Promise(resolve => { resume = resolve; });
const first = quick.addFirstTrack();
await quick.addFirstTrack();
assert.equal(modeRequests,3,"a second invocation is suppressed while waiting for manual mode");
resume();
await first;
assert.equal(adds,1);
assert.equal(root.hidden,true);

const host = new Element(), toolbar = { before: node => assert.equal(node,host) };
for (const key of [".project-switcher",".project-save-state",".project-current-name"])
  host.selectors.set(key,new Element());
const panel = new Element();
panel.classList = { add(){} };
for (const key of ["h2",".project-library-list",".project-library-error","input","[data-new]","[data-import]","[data-save]"])
  panel.selectors.set(key,new Element());
globalThis.document = {
  createElement: tag => tag === "section" ? host : new Element(),
  querySelector: () => toolbar,
};
const requests = [];
let saved = 0, opened = null;
const library = createProjectLibrary({
  root: panel,
  service: () => ({ listProjects: () => new Promise((resolve,reject) => requests.push({resolve,reject})) }),
  current: () => project, open: async id => { opened = id; project = {...blank, project_id:id}; return true; }, save: () => saved++,
});
const list = panel.querySelector(".project-library-list");
const old = library.show();
assert.equal(panel.hidden,false);
assert.equal(list.attributes.get("aria-busy"),"true");
await library.show();
assert.equal(requests.length,1,"opening an already-loading list does not start another read");
requests[0].resolve([{ id:"song-c", name:"Verse", track_count:1, updated_at:1700000000 }]);
await old;
assert.equal(panel.querySelector(".project-library-error").hidden,true);
assert.equal(list.children.length,1);
assert.equal(saved,0,"browsing recent projects must not save the active project");
await list.children[0].onclick();
assert.equal(opened,"song-c");
assert.equal(panel.hidden,false);
assert.equal(list.children[0].attributes.get("aria-current"),"true");
console.log("PASS: first track, mode and project guards, scoped command search, shortcuts, and read-only recent projects");
