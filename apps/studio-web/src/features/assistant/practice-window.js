import { createExcerptPlayer } from "./practice-excerpt.js";
import { createPracticeAudio } from "./practice-audio.js";
import { invoke } from "@tauri-apps/api/core";
import { createMusicAudition } from "./music-audition.js";
import { openMusicDraft } from "./music-draft-dialog.js";
import { t } from "../../shared/i18n.js";
const native = "__TAURI_INTERNALS__" in window;
const audition=native ? createPracticeAudio() : createMusicAudition();
const bus=new BroadcastChannel("reidom.practice.v1");
const sounds = native ? { list:()=>invoke("list_sound_packs"), choose:bundle=>invoke("vst3_choose",{bundle}) } : null;
let active, request, version=0;
const excerptRequests=new Map();
function getExcerptRange(session,project) {
  const id=crypto.randomUUID();
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{excerptRequests.delete(id);reject(Error("主窗口未响应"));},2500);
    excerptRequests.set(id,{resolve,reject,timer});
    bus.postMessage({kind:"excerpt-query",session,project,id});
  });
}
document.title=t("practiceRoom");
function closeWindow() {
  if ("__TAURI_INTERNALS__" in window) import("@tauri-apps/api/window").then(({getCurrentWindow})=>getCurrentWindow().close());
  else window.close();
}
bus.onmessage=({data})=>{
  if(data.kind==="excerpt-reply"){
    const pending=excerptRequests.get(data.id);
    if(pending){clearTimeout(pending.timer);excerptRequests.delete(data.id);data.error?pending.reject(Error(data.error)):pending.resolve(data.range);}
    return;
  }
  if(data.kind==="reply" && request?.id===data.id) {
    data.error ? request.reject(Error(data.error)) : request.resolve(); return;
  }
  if(data.kind!=="context" || (active?.project===data.project && active.session===data.session)) return;
  const ticket=++version;
  request?.reject(Error("作品已切换")); active?.dialog.close();
  const key="reidom.practice.draft.v1:"+data.project;
  let initial=data.initial;
  try { const cached=JSON.parse(localStorage.getItem(key)); if(cached?.source==="draft" && Array.isArray(cached.notes) && Array.isArray(cached.hits)) initial=cached; } catch {}
  const excerpt=native && data.project!=="empty" ? createExcerptPlayer(()=>getExcerptRange(data.session,data.project)) : null;
  const dialog=openMusicDraft({initial,audition,sounds,excerpt,standalone:true,canAttach:data.project!=="empty",
    isCurrent:()=>version===ticket,onSave(draft){localStorage.setItem(key,JSON.stringify(draft));},
    async attach(material) {
      if(request) throw Error("正在引用");
      const id=crypto.randomUUID();let timer;
      try { await new Promise((resolve,reject)=>{
        request={id,resolve,reject};timer=setTimeout(()=>reject(Error("主窗口没有响应，请重新打开试奏室")),4000);
        bus.postMessage({kind:"attach",session:data.session,project:data.project,id,material});
      }); } finally {clearTimeout(timer);request=null;}
    }
  });
  active={project:data.project,session:data.session,dialog,excerpt};
  dialog.addEventListener("close",()=>{excerpt?.dispose();if(version===ticket) closeWindow();},{once:true});
};
bus.postMessage({kind:"ready"});
window.addEventListener("pagehide",()=>{active?.excerpt?.dispose();audition.dispose();bus.close();},{once:true});
