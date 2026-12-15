import assert from "node:assert/strict";
import { appendSection, sectionAtBeat } from "../apps/studio-web/src/features/arrangement/section-actions.js";
import { upsertStructure } from "../apps/studio-web/src/features/arrangement/structure-model.js";

const chorus = {id:"chorus",name:"副歌",start_beats:8,duration_beats:8};
const bridge = {id:"bridge",name:"间奏",start_beats:16,duration_beats:4};
assert.equal(sectionAtBeat([chorus,bridge],7.99),null);
assert.equal(sectionAtBeat([chorus,bridge],8),chorus);
assert.equal(sectionAtBeat([chorus,bridge],16),bridge);
assert.equal(sectionAtBeat([chorus,bridge],20),null);

const chord = {id:"chord",name:"Dm7",start_beats:8,duration_beats:4};
assert.deepEqual(upsertStructure([],chord,true,32),[chord]);
assert.throws(()=>upsertStructure([chord],{...chord,id:"overlap",start_beats:10},true,32),/重叠/);
assert.throws(()=>upsertStructure([], {...chord,name:"x".repeat(33)},true,32),/名称/);

let project = {project_id:"song",revision:1,editing:{mode:"manual",edit_epoch:2},sections:[chorus,bridge]};
const payloads = [], revealed = [], notices = [];
let changeBeforeCommit = false;
const options = {
  getProject:()=>project, reveal:beat=>revealed.push(beat), notify:message=>notices.push(message),
  execute:async (type, payload) => {
    if (changeBeforeCommit) project = {...project,revision:project.revision+1};
    payloads.push([type,payload()]);
    project = {...project,revision:project.revision+1,selection:{range:{start_beats:20,end_beats:36}}};
    return true;
  },
};
assert.equal(await appendSection(options,"missing",1),false);
assert.equal(await appendSection(options,"chorus",2),true);
assert.deepEqual(payloads,[["song.duplicate_section",{section_id:"chorus",copies:2}]]);
assert.deepEqual(revealed,[20]);
assert.match(notices[0],/追加 2 遍/);
changeBeforeCommit = true;
await assert.rejects(()=>appendSection(options,"chorus",1),/作品已变化/);
assert.equal(revealed.length,1);
console.log("PASS: section boundaries, atomic append intent, stale context and chord lane validation");
