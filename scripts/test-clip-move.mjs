import assert from "node:assert/strict";
import { createClipMovePlan, resolveClipDrop, clipEdgeBounds } from "../apps/studio-web/src/features/arrangement/clip-move.js";
import { createClipMovePreview } from "../apps/studio-web/src/features/arrangement/clip-move-preview.js";

const project = {
  tracks:["a","b","c","d","e"].map(track_id => ({track_id})),
  clips:[
    { clip_id:"lead", track_id:"a", start_beats:4, duration_beats:2, notes:[{start_beats:3}] },
    { clip_id:"bass", track_id:"c", start_beats:8, duration_beats:3, notes:[{start_beats:9}] },
    { clip_id:"rhythm", track_id:"a", start_beats:12, duration_beats:1, notes:[] },
  ],
};
const plan = createClipMovePlan(project, ["lead","rhythm","bass"], "bass");
assert.ok(plan);
assert.equal(plan.earliest,3,"includes the retained note before a trimmed clip");
assert.equal(plan.anchor.lane,2);
assert.deepEqual(resolveClipDrop(plan,"d",-50),{ shift:1, trackId:"d", delta:-3 });
assert.deepEqual(resolveClipDrop(plan,"e",0),{ shift:2, trackId:"e", delta:0 });
assert.equal(resolveClipDrop(plan,"b",2),null,"a group cannot cross the first track");
assert.equal(resolveClipDrop(plan,null,2),null);
assert.equal(resolveClipDrop(plan,"c",Infinity),null);
const upper = createClipMovePlan(project,["lead","bass"],"lead");
assert.equal(resolveClipDrop(upper,"e",2),null,"a group cannot cross the last track");
assert.equal(createClipMovePlan(project,["lead","missing"],"lead"),null);
assert.equal(createClipMovePlan(project,["lead"],"bass"),null);
assert.deepEqual(clipEdgeBounds(project.clips[0],"trim-start",2),{ start:5.96875,duration:0.03125,delta:1.96875 });
assert.deepEqual(clipEdgeBounds(project.clips[0],"resize",-4),{ start:4,duration:0.03125,delta:-1.96875 });

class Node {
  dataset = {};
  style = {};
  children = [];
  parentElement = null;
  tokens = new Set();
  classList = {
    remove: token => this.tokens.delete(token),
    toggle: (token, flag) => flag ? this.tokens.add(token) : this.tokens.delete(token),
  };
  append(node) { node.remove(); this.children.push(node); node.parentElement = this; }
  setAttribute() {}
  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter(child => child !== this);
    this.parentElement = null;
  }
}
globalThis.document = { createElement:()=>new Node() };
const rows = project.tracks.map(track => Object.assign(new Node(), { dataset:track }));
const clips = project.clips.map(({clip_id}) => Object.assign(new Node(), { dataset:{clipId:clip_id} }));
rows[0].append(clips[0]); rows[2].append(clips[1]); rows[0].append(clips[2]);
const grid = Object.assign(new Node(),{
  querySelectorAll: selector => selector === ".clip-lane"
    ? rows.map(row=>Object.assign(row,{dataset:{trackId:row.dataset.track_id}})) : clips,
});
const preview = createClipMovePreview(grid,plan,32);
preview.render(resolveClipDrop(plan,"d",1));
assert.equal(grid.dataset.clipDrop,"ready");
assert.equal(rows[1].children.length,2,"two clips on the same source lane stay together");
assert.equal(rows[3].children[0].style.left,"288px");
assert.equal(rows[3].children[0].style.width,"96px");
assert.ok(clips.every(clip=>clip.tokens.has("clip-move-source")));
assert.equal(clips[0].parentElement,rows[0],"preview must never reparent the saved clip");
preview.render(resolveClipDrop(plan,"b",1));
assert.equal(grid.dataset.clipDrop,"blocked");
assert.equal(rows[1].children.length,0);
assert.ok(clips.every(clip=>!clip.tokens.has("clip-move-source")));
preview.render(resolveClipDrop(plan,"e",1));
preview.clear();
assert.equal(grid.dataset.clipDrop,undefined);
assert.equal(rows[4].children.length,0);
assert.deepEqual(rows.map(row=>row.children.length),[2,0,1,0,0]);
console.log("PASS: whole-group lane bounds, anchor mapping, zero-time cross-track moves, clip edges, and preview cleanup");
