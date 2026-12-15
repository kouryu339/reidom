import { t } from "../../../shared/i18n.js";
import { bindStudioDialog } from "../../../shared/studio-dialog.js";
import { parts, pickupLength, isPiano as isKeys } from "./notation.js";
import "./styles.css";

export function openScore(project,download,initialPiano=false,keysOnly=false,showChords=true){
  const tracks=parts(project);
  const pickup=pickupLength(project);
  const title=project.name||"Reidom";
  const timing={tempo_map:project.tempo_map,time_signatures:project.time_signatures,key_signature:project.key_signature};
  const dialog=document.createElement("dialog");
  dialog.className="settings-dialog studio-dialog score-dialog";
  dialog.setAttribute("aria-labelledby","score-title");
  dialog.innerHTML=`<form>
    <header class="studio-dialog-header"><h2 id="score-title">${t("scoreStart")}</h2></header>
    <div class="studio-dialog-body">
      <div class="score-modes"><button type="button">${t("scoreFull")}</button><button type="button">${t("scorePiano")}</button></div>
      <p></p>
      <div class="score-actions"><button type="button">${t("scoreAll")}</button><button type="button">${t("scoreNone")}</button><button type="button">${t("scoreOnly")}</button></div>
      <div class="score-parts"></div>
      <button type="button" data-score-chords hidden></button>
      <button type="button" data-pickup hidden></button>
    </div>
    <footer class="studio-dialog-footer"><p role="status" data-dialog-status></p><button type="button" data-dialog-close>${t("cancel")}</button><button type="submit" class="dialog-primary">${t("scoreStart")}</button></footer>
  </form>`;
  const modal=bindStudioDialog(dialog), form=dialog.querySelector("form");
  const [full,split,all,none,only]=form.querySelectorAll(".studio-dialog-body button");
  const submit=form.querySelector('[type="submit"]');
  const chords=form.querySelector("[data-score-chords]");
  chords.hidden=!project.chords?.length;
  chords.onclick=()=>{showChords=!showChords;refresh();};
  const upbeat=form.querySelector("[data-pickup]");
  timing.pickup=pickup;
  upbeat.hidden=!pickup;
  upbeat.onclick=()=>{timing.pickup=timing.pickup?0:pickup;refresh();};
  let piano=initialPiano, busy=false;
  const controller=new AbortController();
  const selected=new Set(keysOnly?tracks.filter(isKeys):tracks);
  const allowed=p=>!piano||!p.drums;
  const buttons=tracks.map(p=>{
    const b=document.createElement("button");
    b.type="button";b.textContent=p.name;b.title=p.name;
    b.onclick=()=>{if(selected.has(p))selected.delete(p);else selected.add(p);refresh();};
    form.querySelector(".score-parts").append(b);
    return b;
  });
  function refresh(){
    timing.chords=showChords?project.chords||[]:[];
    chords.disabled=busy;
    chords.setAttribute("aria-pressed",String(showChords));
    chords.textContent=t(showChords?"scoreChordsOn":"scoreChordsOff");
    upbeat.disabled=busy;
    upbeat.setAttribute("aria-pressed",!!timing.pickup);
    upbeat.textContent=t(timing.pickup?"pickupOn":"pickupOff")+" · "+pickup/4+" "+t("scoreBeats");
    full.setAttribute("aria-pressed",!piano);split.setAttribute("aria-pressed",piano);
    form.querySelector(".studio-dialog-body p").textContent=t(piano?"scorePianoHint":"scoreFullHint");
    for(const b of [full,split,all,none,only])b.disabled=busy;
    only.hidden=!tracks.some(isKeys);
    buttons.forEach((b,i)=>{
      b.disabled=busy||!allowed(tracks[i]);
      b.setAttribute("aria-pressed",allowed(tracks[i])&&selected.has(tracks[i]));
    });
    const count=tracks.filter(p=>allowed(p)&&selected.has(p)).length;
    submit.disabled=!count||busy;
    modal.message(count?"":t("scoreEmpty"));
  }
  full.onclick=()=>{piano=false;refresh();};
  split.onclick=()=>{piano=true;refresh();};
  all.onclick=()=>{tracks.forEach(p=>selected.add(p));refresh();};
  none.onclick=()=>{selected.clear();refresh();};
  only.onclick=()=>{piano=true;selected.clear();tracks.filter(isKeys).forEach(p=>selected.add(p));refresh();};
  dialog.onclose=()=>{controller.abort();dialog.remove();};
  form.onsubmit=async event=>{
    event.preventDefault();
    if(submit.disabled)return;
    busy=true;refresh();modal.message(t("scoreBusy")+"…");
    const caption=t(piano?"scorePiano":"scoreFull");
    try{
      const { printScore }=await import("./pdf.js");
      const blob=await printScore({parts:tracks.filter(p=>selected.has(p)&&allowed(p)),timing,title,caption,piano},controller.signal,
        (i,n)=>modal.message(t("scoreBusy")+" · "+i+" / "+n));
      if(!dialog.open)return;
      download(blob,title.replace(/[\\/:*?"<>|]/g,"_")+" - "+caption+".pdf");
      dialog.close();
    }catch(e){
      busy=false;refresh();modal.message(t("scoreFailed")+" · "+e.message,true);
    }
  };
  refresh();
  modal.show({focus:full});
}
