import assert from "node:assert/strict";
import { createClipInspector } from "../apps/studio-web/src/features/clips/clip-inspector.js";
import { createTrackHeader, updateTrackHeader } from "../apps/studio-web/src/features/arrangement/track-header.js";
import { pinnedClip, reconcileDetailTargets } from "../apps/studio-web/src/features/workspace/detail-targets.js";

const clip = { clip_id:"clip-a", track_id:"a", name:"Verse", start_beats:0.0625, duration_beats:2.78125 };
const project = { project_id:"p", editing:{edit_epoch:2}, tracks:[{track_id:"a"},{track_id:"b"}], clips:[clip] };
const state = { editorClipId:"clip-a", inspectorClipId:"clip-a", effectsTrackId:"b", detailPanel:"clip", activeTrackId:"b" };
const { activeTrackId, ...targets } = state;
assert.deepEqual(reconcileDetailTargets(project,state,false),{ ...targets, editorOpen:false });
assert.deepEqual(reconcileDetailTargets({ ...project,clips:[] },{ ...state,detailPanel:"effects" },false),{
  editorClipId:null, inspectorClipId:null, effectsTrackId:"b", detailPanel:"effects", editorOpen:false,
});
assert.equal(reconcileDetailTargets({ ...project,clips:[] },state,false).detailPanel,null);
assert.equal(reconcileDetailTargets(project,{ ...state,detailPanel:"editor" },false).editorOpen,true);
assert.deepEqual(reconcileDetailTargets(project,state,true),{
  editorClipId:null, inspectorClipId:null, effectsTrackId:null, detailPanel:null, editorOpen:false,
});
assert.equal(pinnedClip(project, "clip-a"),clip);

const events = {};
const inputs = Array.from({length:3}, () => ({value:""}));
const form = { querySelectorAll: () => inputs, addEventListener: (event,callback) => events[event] = callback };
const title = {};
let current = clip, manual = true, beforeCommand = () => {}, payload, error;
const inspector = createClipInspector({
  root:{ querySelector: selector => selector === "#clip-properties-title" ? title : form },
  getProject: () => project, getTarget: () => current, canEdit: () => manual,
  executeCommand: async (type, build) => {
    assert.equal(type, "clips.set_properties");
    beforeCommand();
    try {
      payload = build();
      current = { ...current, name:payload.name, start_beats:payload.start_beats, duration_beats:payload.duration_beats };
      inspector.render();
      return true;
    } catch (failure) { error = failure; }
  },
});
const submit = () => events.submit({ preventDefault() {} });
inspector.render();
assert.equal(title.textContent,"Verse");
assert.deepEqual(inputs.map(input=>input.value),["Verse","0.0625","2.78125"]);
inputs[0].value = " Verse 2 ";
inspector.render();
assert.equal(inputs[0].value," Verse 2 ");
await submit();
assert.deepEqual(payload,{ clip_ids:["clip-a"], name:"Verse 2", start_beats:0.0625, duration_beats:2.78125 });
assert.equal(inputs[0].value,"Verse 2");
inputs[1].value = "5";
beforeCommand = () => { current = { ...current, start_beats:3 }; inspector.render(); };
await submit();
assert.match(error.message,/已变化/);
assert.equal(inputs[1].value,"5");
beforeCommand = () => { throw new Error("read-only must not enqueue a command"); };
manual = false;
await submit();
current = null;
inspector.render();
assert.equal(form.hidden,true);

class Element {
  children = [];
  attributes = new Map();
  dataset = {};
  append(...nodes) { this.children.push(...nodes); }
  addEventListener(type, callback) { this[type] = callback; }
  querySelector(selector) { return this.children.find(child => "." + child.className === selector); }
  setAttribute(name, value) { this.attributes.set(name, value); }
  getAttribute(name) { return this.attributes.get(name); }
  removeAttribute(name) { this.attributes.delete(name); }
}
globalThis.document = { createElement: () => new Element() };
const calls = [];
const options = {
  track:{ track_id:"a", name:"Piano", mute:true, arm:true }, index:0, active:false, selected:false, manual:true, effects:2,
  select: () => calls.push("select"), toggle: key => calls.push(key), openSound: () => calls.push("sound"),
  openMenu: (event, anchor) => calls.push(anchor.className),
};
const header = createTrackHeader(options);
const [identity, controls, meter] = header.children;
const [record,mute, solo, sound] = controls.children;
assert.equal(mute.attributes.get("aria-pressed"),"true");
assert.equal(record.attributes.get("aria-pressed"),"false");
assert.equal(meter.dataset.trackMeter,"a");
header.children[0].onclick();
record.onclick(); mute.onclick(); solo.onclick(); sound.onclick();
identity.keydown({ key:"F10", shiftKey:true });
assert.deepEqual(calls,["select","record","mute","solo","sound","track-identity"]);
updateTrackHeader(header,{selected:true,active:true});
assert.equal(identity.attributes.get("aria-pressed"),"true");
assert.equal(identity.attributes.get("aria-current"),"true");
const readonly = createTrackHeader({ ...options, manual:false });
assert.deepEqual(readonly.children[1].children.map(control=>Boolean(control.hidden)),[true,true,true,false]);
readonly.children[0].keydown({ key:"ContextMenu" });
assert.deepEqual(calls.slice(6),[],"read-only tracks have no edit menu");
console.log("Workspace detail target, precision, stale edits, and track header checks passed.");
