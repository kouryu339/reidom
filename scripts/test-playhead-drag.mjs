import assert from "node:assert/strict";
import { bindPlayheadDrag } from "../apps/studio-web/src/shared/playhead-drag.js";

const handlers = {};
let captured;
const surface = { dataset:{}, addEventListener:(name, fn)=>{handlers[name]=fn;},
  setPointerCapture:id=>{captured=id;}, hasPointerCapture:id=>captured===id,
  releasePointerCapture:()=>{captured=undefined;},
};
const previews=[], commits=[];
let aborted=0;
bindPlayheadDrag(surface, {
  begin:()=>({x:100,pixels:32,offset:8,min:8,max:12,snap:beat=>Math.round(beat*4)/4}),
  preview:beat=>previews.push(beat), commit:beat=>commits.push(beat),cancel:()=>aborted++,
});
const emit=(event,clientX,more={})=>handlers[event]({button:0,pointerId:1,clientX,
  preventDefault(){},stopImmediatePropagation(){},...more});
emit("pointerdown",117);
assert.equal(captured,1);
assert.equal(previews.at(-1),8.5);
emit("pointermove",121);
assert.equal(previews.at(-1),8+21/32);
emit("pointermove",137,{pointerId:9});
assert.equal(previews.at(-1),8+21/32);
assert.deepEqual(commits,[]);
emit("pointerup",500);
assert.deepEqual(commits,[12]);
assert.equal(captured,undefined);

emit("pointerdown",117);
emit("pointercancel",127);
assert.equal(aborted,1);
assert.deepEqual(commits,[12]);
emit("pointerdown",118,{ctrlKey:true});
assert.equal(captured,undefined);
console.log("PASS: captured playhead, unsnapped drag, snapped click, pointer cancellation and boundary clamping");
