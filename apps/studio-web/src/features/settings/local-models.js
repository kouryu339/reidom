import { t } from "../../shared/i18n.js";

export function createLocalModels({dialog,invoke}) {
  const page=dialog.querySelector("#settings-local");
  const find=s=>page.querySelector(s);
  const folder=find(".model-folder button"), rows=find(".model-list");
  const feedback=find("[role=status]"), progress=find("progress"), copy=find(".model-copy");
  const bpm=find("input"), language=find("select");
  let timer, generation=0, pending=false, running=false, resultPath, lastState;
  const stop=()=>{ generation++; clearTimeout(timer); pending=false; lastState=null; };
  const call=request=>invoke("local_models",{request});
  function updateButtons() {
    folder.disabled=pending||running;
    for (const b of rows.querySelectorAll("button")) b.disabled=pending||running;
  }
  function error(reason) {
    feedback.dataset.error="";
    feedback.textContent=String(reason);
  }
  async function load(request={action:"list"}) {
    if (pending && request.action==="list") return;
    clearTimeout(timer);
    const ticket=++generation;
    pending=request.action!=="list";
    if (pending) updateButtons();
    try {
      if(request.action!=="list") await call(request);
      if(ticket!==generation) return;
      const {directory,models,job}=await call({action:"list"});
      if(ticket!==generation) return;
      running=job?.state==="running";
      const signature=JSON.stringify([directory,models,job]);
      if(signature===lastState && !pending) return;
      lastState=signature;
      find(".model-folder span").textContent=directory;
      find(".model-folder span").title=directory;
      progress.hidden=!running;
      progress.value=job?.progress??0;
      resultPath=job?.result?.midi_path;
      copy.hidden=!resultPath;
      delete feedback.dataset.error;
      feedback.textContent="";
      if (running) feedback.textContent=job.model+" · "+t(job.action==="download"?"modelFetching":"modelBusy")+" "+job.progress+"%";
      else if(job?.state==="failed") error(job.result.error);
      else if(resultPath) feedback.textContent=job.result.note_count+" "+t("modelNotes")+" · "+resultPath;
      for(const model of models) {
        let row=[...rows.children].find(item=>item.dataset.id===model.id);
        if(!row){
          row=document.createElement("div");
          row.dataset.id=model.id;
          row.innerHTML='<div><strong></strong><small></small></div><button type="button"></button>';
          rows.append(row);
        }
        const button=row.querySelector("button");
        const names={"basic-pitch":"Basic Pitch","oaf-drums":"OaF Drums"};
        row.querySelector("strong").textContent=names[model.id] ?? model.id.replace("game-","GAME ").replace(/ [a-z]/,s=>s.toUpperCase());
        const size=model.bytes<1e6?Math.round(model.bytes/1e3)+" KB":Math.round(model.bytes/1e6)+" MB";
        row.querySelector("small").textContent="v"+model.version+" · "+size+(model.ready?" · "+t("modelReady"):"");
        button.textContent=t(model.ready?"modelRun":job?.state==="failed"&&job.model===model.id?"modelRetry":"modelDownload");
        button.setAttribute("aria-label",button.textContent+" "+model.id);
        button.classList.toggle("dialog-primary",model.ready);
        button.onclick=()=>{
          if(model.ready&&!bpm.reportValidity()) return;
          void load(model.ready ? {action:"transcribe",model:model.id,bpm:bpm.valueAsNumber,...(model.id.startsWith("game-")?{language:language.value}:{})} :
            {action:"download",model:model.id});
        };
      }
    } catch(e) {
      if(ticket===generation) error(e);
    } finally {
      if(ticket===generation){
        pending=false;
        updateButtons();
        timer=setTimeout(()=>load(),running?1000:4000);
      }
    }
  }
  folder.onclick=()=>load({action:"choose_directory"});
  copy.onclick=async()=>{
    try { await navigator.clipboard.writeText(resultPath); feedback.textContent=t("modelCopied")+" · "+resultPath; }
    catch(e){error(String(e)+" · "+resultPath);}
  };
  return {load,stop};
}
