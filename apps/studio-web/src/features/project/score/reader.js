import { bindScoreZoom } from "./zoom.js";
import { parts, pickupLength, isPiano } from "./notation.js";
import { t, onLocaleChange } from "../../../shared/i18n.js";

export function createScoreReader({seek,exportPDF,restore,onViewChange}){
  const toggle=document.querySelector(".score-switch");
  const [tracks,sheet]=toggle.children;
  const view=document.querySelector("#score-reader");
  const paper=view.querySelector(".score-paper");
  bindScoreZoom(view,paper);
  const [full,piano,only]=view.querySelectorAll(".score-modes button");
  const [chords,follow]=view.querySelectorAll(".score-options button");
  const save=view.querySelector('[data-chrome-label="scoreStart"]');
  const [prev,next]=view.querySelectorAll(".score-pages button");
  let showChords=true;
  const counter=view.querySelector("output"),status=view.querySelector("[role=status]");
  let project,worker,key,starts=[],page=0,pages=0,tick=0,current=-1,notes=[];
  let split=false,following=true,keysOnly=false;
  function buttons(){
    for(const [button,on] of [[tracks,view.hidden],[sheet,!view.hidden],[full,!split],[piano,split&&!keysOnly],[only,keysOnly],[follow,following]])
      button.setAttribute("aria-pressed",String(on));
    prev.disabled=page<=1;
    next.disabled=page>=pages;
    counter.value=pages?page+" / "+pages:"";
  }
  function reset(){
    worker?.terminate();worker=null;key=null;
    starts=[];notes=[];page=pages=0;current=-1;
    paper.replaceChildren();
    buttons();
  }
  function show(value){
    if(value===!view.hidden)return;
    onViewChange(value);
    view.hidden=!value;
    if(value){following=true;load();}
    else {reset();restore();}
  }
  function goto(n){
    if(!worker||n<1||n>pages||n===page)return;
    page=n;notes=[];current=-1;
    paper.replaceChildren();
    worker.postMessage({page});
    buttons();
  }
  function highlight(force=false){
    const bar=starts.findLast(m=>m.tick<=tick);
    if(!bar)return;
    if(following&&bar.page!==page){goto(bar.page);return;}
    for(const n of notes){
      const active=n.start<=tick&&tick<n.end;
      if(n.active!==active)n.node.classList.toggle("playing",active);
      n.active=active;
    }
    if(!force&&current===bar.tick)return;
    current=bar.tick;
    const measure=paper.querySelector("#rdm-"+current);
    paper.querySelector(".current-bar")?.classList.remove("current-bar");
    if(!measure)return;
    measure.classList.add("current-bar");
    if(following){
      const box=measure.getBoundingClientRect(),port=paper.getBoundingClientRect();
      if(box.top<port.top||box.bottom>port.bottom||box.left<port.left||box.right>port.right){
        paper.scrollTop+=box.top-port.top-30;
        paper.scrollLeft+=box.left-port.left-45;
      }
    }
  }
  function load(){
    chords.hidden=!project.chords?.length;
    chords.setAttribute("aria-pressed",String(showChords));
    chords.textContent=t(showChords?"scoreChordsOn":"scoreChordsOff");
    const timing={tempo_map:project.tempo_map,time_signatures:project.time_signatures,key_signature:project.key_signature,pickup:pickupLength(project)};
    timing.chords=showChords?project.chords||[]:[];
    const all=parts(project);
    only.hidden=!all.some(isPiano);
    if(only.hidden)keysOnly=false;
    const shown=all.filter(p=>!split||(!p.drums&&(!keysOnly||isPiano(p))));
    const signature=JSON.stringify([project.project_id,split,timing,shown]);
    if(key===signature)return;
    reset();key=signature;
    if(!shown.length){status.textContent=t("scoreUnavailable");return;}
    status.textContent=t("scoreBusy")+"…";
    const job=new Worker(new URL("./engrave.worker.js",import.meta.url),{type:"module"});
    worker=job;
    const fail=message=>{
      if(worker!==job)return;
      reset();status.textContent=t("scoreError")+": "+message;
    };
    job.onerror=e=>fail(e.message);
    job.onmessage=({data})=>{
      if(worker!==job)return;
      if(data.error)return fail(data.error);
      if(data.starts){
        starts=data.starts;pages=data.pages;
        goto(starts.findLast(m=>m.tick<=tick)?.page||1);
      }else if(data.page===page){
        const doc=new DOMParser().parseFromString(data.svg,"image/svg+xml");
        if(doc.documentElement.localName!=="svg")return fail("SVG");
        paper.replaceChildren(document.importNode(doc.documentElement,true));
        paper.scrollTop=paper.scrollLeft=0;
        notes=[...paper.querySelectorAll('[id^="rdn-"],[id^="rdh-"]')].map(node=>{
          const [,start,len]=node.id.split("-").map(Number);
          return {node,start,end:start+len};
        });
        status.textContent=t("scoreHint");
        highlight(true);
      }
    };
    job.postMessage({parts:shown,timing,piano:split,title:project.name,screen:true});
  }
  paper.onclick=e=>{
    const target=e.target.closest('[id^="rdn-"],[id^="rdh-"],[id^="rdm-"]');
    if(target)void seek(Number(target.id.split("-")[1])/4);
  };
  function translate(){
    prev.title=t("scorePrev");next.title=t("scoreNext");
    prev.setAttribute("aria-label",prev.title);next.setAttribute("aria-label",next.title);
    chords.textContent=t(showChords?"scoreChordsOn":"scoreChordsOff");
    if(!view.hidden && paper.firstElementChild)status.textContent=t("scoreHint");
    else if(worker)status.textContent=t("scoreBusy")+"…";
    else if(!view.hidden && !key)status.textContent=t("scoreUnavailable");
  }
  translate();onLocaleChange(translate);
  tracks.onclick=()=>show(false);
  sheet.onclick=()=>show(true);
  full.onclick=()=>{split=false;keysOnly=false;buttons();load();};
  piano.onclick=()=>{split=true;keysOnly=false;buttons();load();};
  only.onclick=()=>{split=true;keysOnly=true;buttons();load();};
  follow.onclick=()=>{following=!following;buttons();highlight(true);};
  prev.onclick=()=>{following=false;goto(page-1);};
  next.onclick=()=>{following=false;goto(page+1);};
  chords.onclick=()=>{showChords=!showChords;load();};
  save.onclick=exportPDF;
  return {
    showChords:()=>showChords,
    piano:()=>!view.hidden&&split,
    keysOnly:()=>!view.hidden&&keysOnly,
    sync(value){
      const changed=project?.project_id!==value.project_id;
      project=value;
      toggle.hidden=!project.tracks?.length;
      if(view.hidden)return;
      if(toggle.hidden||changed){view.hidden=true;onViewChange(false);reset();return;}
      load();
    },
    position(beat){
      const nextTick=beat*4;
      if(nextTick!==tick){tick=nextTick;if(!view.hidden)highlight();}
    },
  };
}
