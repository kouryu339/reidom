export {createViewer} from "./viewer.js";

// Mount one isolated instance of the same Studio page used by desktop.
export function createStudio({target,project,onCommand,onRequest,onSave,audio=false}){
  const frame=document.createElement("iframe");
  const src=new URL("index.html#embedded",import.meta.url);
  if(src.origin!==location.origin) throw Error("Serve Studio from the embedding origin");
  frame.title="Reidom Studio";
  frame.style.cssText="width:100%;height:100%;border:none;display:block";
  let port, current=project;
  const writable=Boolean(onCommand||onRequest);
  const snapshot=()=>({ui_snapshot:{
    project:{...current,editing:{edit_epoch:current.editing?.edit_epoch??0,
      mode:!writable?"ai":onRequest?(current.editing?.mode??"ai"):"manual"}},
    selection:current.selection
  }});
  function update(next){
    if(!next?.project_id || (current && (current.project_id!==next.project_id || next.revision<current.revision ||
      (next.editing?.edit_epoch??0)<(current.editing?.edit_epoch??0)))) throw Error("Stale or unrelated project");
    current=next;
    port?.postMessage({type:"changed"});
  }
  async function request(name,args){
    if(name==="engine_snapshot")return snapshot();
    if(name==="engine_apply_command" && onCommand){
      const next=await onCommand(args.command);
      update(next);
      return {snapshot:snapshot()};
    }
    if(name==="engine_write_autosave" && onSave){await onSave(current);return {saved:true};}
    if(onRequest){
      const result=await onRequest(name,args);
      const next=(result?.snapshot??result)?.ui_snapshot?.project;
      if(next)update(next);
      return result;
    }
    if(name==="list_sound_packs")return [];
    if(name==="engine_export_project")return {project:current,schema:"reidom-project-file/v1"};
    throw Error("Host must implement "+name);
  }
  function ready(e){
    if(e.origin!==src.origin || e.source!==frame.contentWindow || e.data?.type!=="reidom:ready")return;
    port?.close();
    const {port1,port2}=new MessageChannel();
    port=port1;
    port1.onmessage=async({data:{id,name,args}})=>{
      try{port1.postMessage({id,result:await request(name,args)});}
      catch(e){port1.postMessage({id,error:String(e)});}
    };
    frame.contentWindow.postMessage({type:"reidom:init",capabilities:{write:writable,audio,embedded:true,save:Boolean(onSave||onRequest),mode:Boolean(onRequest)}},src.origin,[port2]);
  }
  window.addEventListener("message",ready);
  frame.src=src.href;target.replaceChildren(frame);
  return {update,destroy(){window.removeEventListener("message",ready);port?.close();frame.remove();}};
}
