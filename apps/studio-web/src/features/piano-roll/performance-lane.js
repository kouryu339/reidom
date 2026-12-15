import { createClipNoteCommit } from "./clip-note-session.js";
import { noteGridLayout } from "./note-writing.js";

const lanes = {
  velocity: "力度", expression: "表情", pitch_bend: "弯音", modulation: "调制", aftertouch: "触后",
};
const presets = [
  ["连奏", {legato:true, gate:1, sustain_beats:0}],
  ["跳音", {legato:false, gate:.48, sustain_beats:0, glide_ms:0}],
  ["滑音 · 85 ms", {glide_ms:85}],
  ["揉弦 · 长音", {vibrato:{delay_ms:350,rate_hz:5.5,depth_cents:24}}],
  ["渐强", {expression:[[0,.42],[1,1]]}],
  ["渐弱", {expression:[[0,1],[1,.35]]}],
  ["延音 · 半拍", {sustain_beats:.5, gate:1, legato:false}],
  ["力度微调 ±5", null],
  ["清除演奏表情", {}],
];

export function createPerformanceLane({ panel, menu, getContext, execute, selectedNotes, report }) {
  const stage = panel.querySelector(".roll-stage");
  const row = document.createElement("div");
  row.className = "performance-row";
  row.hidden = true;
  row.innerHTML = `<button type="button" aria-haspopup="menu"></button>
    <div class="performance-graph" hidden>
      <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none"><polyline/></svg>
    </div>`;
  stage.append(row);
  const trigger = row.querySelector("button"), graph = row.querySelector(".performance-graph");
  let lane = "velocity", clipId, busy = false, drag, selection;
  function prepare() {
    const notes = selectedNotes(), commit = createClipNoteCommit({getContext,execute});
    return async transform => {
      if (busy || !notes.length) return;
      busy = true;
      try {
        await commit(notes.map(({note_id,start_beats,duration_beats,velocity,performance}) =>
          ({note_id,start_beats,duration_beats,velocity,...transform(performance || {},velocity)})));
      } catch(error) { report(error.message); }
      finally { busy = false; refresh(); }
    };
  }
  function apply(patch) {
    if (patch?.expression) lane = "expression";
    if (patch && !Object.keys(patch).length) lane = "velocity";
    return prepare()((prev,velocity) => patch === null
      ? {velocity:Math.max(1,Math.min(127,velocity+Math.floor(Math.random()*11)-5))}
      : {performance:Object.keys(patch).length ? {...prev,...patch} : {}});
  }
  trigger.onclick = event => menu.open(event, [
    ...Object.entries(lanes).map(([key,name]) => ({
      label:(key === lane ? "✓ " : "")+name, run:() => { lane=key; refresh(); },
    })),
    ...presets.map(([label,patch]) => ({label, run:() => apply(patch)})),
  ],trigger);
  function layout() {
    const {velocityHeight} = noteGridLayout(stage.clientHeight);
    row.style.height = Math.max(28,velocityHeight)+"px";
    row.style.bottom = velocityHeight ? "9px" : "0";
  }
  new ResizeObserver(layout).observe(stage);
  const percent = v => lane === "pitch_bend" ? (v+200)/4 : v*100;
  function draw(points) {
    const path = [[0,points[0][1]], ...points, [1,points.at(-1)[1]]];
    graph.querySelector("polyline").setAttribute("points",path.map(([x,y]) => [x*100,100-percent(y)].join(",")).join(" "));
    graph.querySelectorAll("button").forEach((handle,i) => {
      const [x,y] = points[i];
      handle.style.left = x*100+"%";
      handle.style.top = 100-percent(y)+"%";
      handle.title = lanes[lane]+" · "+Math.round(x*100)+"% · "+(lane==="pitch_bend" ? y+" 音分" : Math.round(y*100)+"%");
      handle.setAttribute("aria-label",handle.title);
    });
  }
  function refresh() {
    if (drag) return;
    trigger.textContent = lanes[lane]+" ▾";
    trigger.title = "切换控制曲线或应用演奏表情";
    graph.hidden = lane === "velocity";
    graph.querySelectorAll("button").forEach(b=>b.remove());
    if (graph.hidden || row.hidden) return;
    const notes = selectedNotes();
    const initial = lane==="expression" ? 1 : 0;
    const points = structuredClone(notes[0]?.performance?.[lane] ?? [[0,initial],[.5,initial],[1,initial]]);
    graph.title = "从音头到音尾 · 点击添加，拖动调整，右键移除。曲线应用于全部所选音符";
    const save = (commit,index) => {
      const key = lane;
      return commit(prev => ({performance:{...prev,[key]:points}})).then(() =>
        graph.querySelectorAll("button")[index]?.focus({preventScroll:true}));
    };
    const position = event => {
      const box = graph.querySelector("svg").getBoundingClientRect();
      const fraction = v => Math.round(Math.max(0,Math.min(1,v))*1000)/1000;
      const y = fraction(1-(event.clientY-box.top)/box.height);
      return [fraction((event.clientX-box.left)/box.width),lane==="pitch_bend" ? Math.round(y*400-200) : y];
    };
    graph.onpointerdown = event => {
      if (event.button || busy || drag) return;
      const i = [...graph.querySelectorAll("button")].indexOf(event.target);
      if (i < 0) {
        if (points.length>=32) return report("每条曲线最多 32 个点");
        const point = position(event);
        if (points.some(([x])=>x===point[0])) return;
        points.push(point);
        points.sort((a,b)=>a[0]-b[0]);
        return void save(prepare(),points.indexOf(point));
      }
      event.target.setPointerCapture(event.pointerId);
      drag = {i, commit:prepare(), id:event.pointerId};
    };
    graph.onpointermove = event => {
      if (drag?.id!==event.pointerId) return;
      const {i}=drag, [x,y]=position(event);
      if (x>(points[i-1]?.[0]??-1) && x<(points[i+1]?.[0]??2)) points[i][0]=x;
      points[i][1]=y;
      drag.changed=true;
      draw(points);
    };
    graph.onpointerup = event => {
      if (drag?.id!==event.pointerId) return;
      const {i,commit,changed}=drag;
      drag=null;
      if (changed) void save(commit,i);
    };
    graph.onlostpointercapture = graph.onpointercancel = () => { if (drag) {drag=null; refresh();} };
    points.forEach((point,i) => {
      const handle = document.createElement("button");
      handle.type="button";
      const remove = event => {
        event.preventDefault();
        if (busy || points.length===1) return;
        points.splice(i,1);
        void save(prepare(),Math.max(0,i-1));
      };
      handle.oncontextmenu=remove;
      handle.onkeydown = event => {
        if (event.key==="Delete") return remove(event);
        if (!["ArrowUp","ArrowDown"].includes(event.key) || busy) return;
        event.preventDefault(); event.stopPropagation();
        const y = percent(point[1])+(event.key==="ArrowUp"?1:-1);
        const value = Math.min(100,Math.max(0,y));
        point[1] = lane==="pitch_bend" ? value*4-200 : value/100;
        void save(prepare(),i);
      };
      graph.append(handle);
    });
    draw(points);
  }
  return {
    open:()=>trigger.click(),
    render(active,id) {
      const next = active ? selectedNotes().map(n=>n.note_id).join("\n") : "";
      if (next !== selection) drag = null;
      selection = next;
      if (!active || clipId!==id) {lane="velocity"; drag=null;}
      clipId=id;
      row.hidden=!active;
      refresh();
    },
  };
}
