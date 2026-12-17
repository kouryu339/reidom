import assert from "node:assert/strict";
import { formatGain, formatPan } from "../apps/studio-web/src/features/audio/mix-values.js";
import { countEnabledEffects, effectPresetPatch, effects } from "../apps/studio-web/src/features/effects/effect-catalog.js";
import { createTrackMixSession } from "../apps/studio-web/src/features/effects/track-mix-session.js";
import { createTrackMixPanel } from "../apps/studio-web/src/features/effects/track-mix-panel.js";

assert.equal(formatGain(1), "0.0 dB");
assert.equal(formatGain(0), "−∞ dB");
assert.equal(formatPan(-0.52), "左 52%");
assert.equal(formatPan(0), "居中");
assert.equal(formatPan(0.35), "右 35%");
assert.equal(effectPresetPatch("reverb","short"), null);
assert.equal(effectPresetPatch("missing","default"), null);
for (const effect of effects) {
  for (const preset of [...effect.presets, { id:"default" }]) {
    const patch = effectPresetPatch(effect.id, preset.id);
    assert.equal(patch.enabled,true);
    assert.equal(Object.keys(patch.parameters).length,effect.parameters.length);
    for (const { key, min, max } of effect.parameters) {
      assert.ok(patch.parameters[key] >= min && patch.parameters[key] <= max);
    }
  }
}
const a = { track_id:"a", name:"键盘", instrument:"piano", volume:0.8, pan:0, effects:{} };
const b = { track_id:"b", name:"鼓组", instrument:"drums", volume:0.7, pan:0, effects:{} };
let target = { key:"project-a:1:1", track:a };
let manual = true;
const queued = [];
const session = createTrackMixSession({ getTarget:()=>target, canEdit:()=>manual, execute:(type, payload)=>queued.push([type,payload]) });
manual = false;
session.submit("routes.set_state", () => ({state:{mute:true}}));
assert.equal(queued.length,0);
manual = true;
session.submit("routes.set_state", track => ({ state:{mute:!track.mute} }));
target = { ...target, track:{...a,mute:true} };
assert.deepEqual(queued[0][1](),{track_id:"a",state:{mute:false}});
target = { key:"project-a:1:2", track:b };
assert.throws(queued[0][1],/轨道设置已切换/);
session.submit("effects.set_state", () => effectPresetPatch("reverb","hall"));
manual = false;
assert.throws(queued[1][1],/轨道设置已切换/);

// Exercise the real panel's mount, live drafts and command event handlers.
class Element {
  constructor(tag) {
    this.tag = tag;
    this.dataset = {};
    this.attrs = {};
    this.events = {};
    this.style = {setProperty:(key,value)=>{ this.style[key]=value; }};
    this.children = [];
    this.value = "";
  }
  append(...nodes) { this.children.push(...nodes); }
  get valueAsNumber() { return Number(this.value); }
  toggleAttribute(key,on) { if (on) this.attrs[key]=""; else delete this.attrs[key]; }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(key, value) { this.attrs[key] = value; }
  addEventListener(type, fn) { this.events[type] = fn; }
  emit(type) { this.events[type]?.(); }
  contains(node) { return this === node || this.children.some(child => child.contains(node)); }
  find(test) {
    if (test(this)) return this;
    for (const child of this.children) {
      const match = child.find(test);
      if (match) return match;
    }
  }
}
globalThis.document = { createElement: tag => new Element(tag) };
globalThis.Option = class extends Element {
  constructor(label, value) { super("option"); this.textContent = label; this.value = value; }
};
const root = new Element("section");
const submitted = [];
let openMaster = 0;
let release;
let gate;
const controller = createTrackMixPanel({
  root, getTarget:()=>target, canEdit:()=>manual, openMaster:()=>openMaster++, chooseSound:()=>{}, onClose:()=>{},
  async execute(type, payload) {
    if (gate) await gate;
    const command = payload();
    submitted.push([type,command]);
    if (type === "routes.set_state") target = { ...target, track:{...target.track,...command.state} };
    if (type === "effects.set_state") target = { ...target, track:{...target.track,
      effects:{...target.track.effects,[command.effect]:{...command.parameters,enabled:command.enabled}},
    }};
    controller.render();
    return true;
  },
});
const flush = () => new Promise(setImmediate);
manual = true;
target = { key:"project-a:1:1", track:a };
controller.render();
const volume = root.find(node => node.attrs["aria-label"] === "音量");
const masterLink = root.find(node => "openMasterOutput" in node.dataset);
masterLink.onclick();
assert.equal(openMaster,1);
volume.value = "0.45";
volume.emit("input");
assert.equal(volume.style["--mix-value"],"30%");
target = { ...target, track:{...a,volume:0.95} };
controller.render();
assert.equal(root.find(node => node.attrs["aria-label"] === "音量"),volume);
assert.equal(volume.value,"0.45","snapshot redraw preserves the active slider draft");
gate = new Promise(resolve => {release=resolve;});
volume.emit("change");
controller.render();
assert.equal(volume.value,"0.45");
release();
await flush();
gate = null;
assert.deepEqual(submitted[0],["routes.set_state",{ track_id:"a",state:{volume:0.45} }]);

const details = root.find(node => node.className === "mix-effect-details");
details.open = true;
const preset = root.find(node => node.attrs["aria-label"] === "三段均衡预设");
preset.value = "bright";
preset.emit("change");
await flush();
assert.deepEqual(submitted[1],["effects.set_state",{track_id:"a",...effectPresetPatch("eq","bright")}]);
assert.equal(submitted.length,2,"a preset is one command");
assert.equal(countEnabledEffects(target.track),1);
assert.equal(root.find(node => node.className === "mix-effect-details"),details);
assert.ok(details.open);
target = { key:"project-a:1:2",track:b };
controller.render();
volume.value = "0.12";
volume.emit("change");
assert.equal(submitted.length,2,"detached controls cannot edit a new track");
target = null;
controller.render();
assert.equal(root.children.length,0);
console.log("PASS: mix units, complete presets, live drafts, pinned targets, detached controls and single-command apply");
