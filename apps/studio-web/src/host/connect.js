// Studio receives requests through a single capability-limited port, never a global invoke shim.
export async function connectStudio() {
  if (window.parent!==window && location.hash==="#embedded") return connectPort();
  const token=new URLSearchParams(location.hash.slice(1)).get("reidom");
  if (!token) return null;
  const rpc=async body=>{
    const response=await fetch("/api/v1",{method:"POST",headers:{
      Authorization:"Bearer "+token,"Content-Type":"application/json"
    },body:JSON.stringify(body)});
    if (!response.ok) throw Error("Reidom Host: "+response.status);
    const data=await response.json();
    if (data.error) throw Error(data.error);
    return data;
  };
  const initial=await rpc({name:"capabilities"});
  let reportError;
  return {capabilities:initial.result,
    async invoke(name,args){
      const reply=await rpc({name,args});
      if(reply.saveError) reportError?.(reply.saveError);
      return reply.result;
    },
    async subscribe(refresh,report){
      reportError=report;
      let since=initial.version, disconnected=false;
      while(true){
        try {
          const {version}=await rpc({name:"watch",since});
          if (version!==since || disconnected) await refresh();
          since=version;disconnected=false;
        }catch(e){
          if (!disconnected) report(e);
          disconnected=true;
          await new Promise(resolve=>setTimeout(resolve,2000));
        }
      }
    }
  };
}
function connectPort(){
  return new Promise(resolve=>{
    function receive(e){
      if (e.source!==parent || e.origin!==location.origin || e.data?.type!=="reidom:init" || !e.ports.length) return;
      window.removeEventListener("message",receive);
      const port=e.ports[0], pending=new Map();
      let refresh,changed=false;
      port.onmessage=({data})=>{
        if(data.type==="changed"){changed=true;refresh?.();return;}
        pending.get(data.id)?.(data);
      };
      resolve({capabilities:e.data.capabilities,
        subscribe(fn,report){refresh=()=>fn().catch(report);if(changed)refresh();},
        invoke(name,args){
          return new Promise((ok,fail)=>{
            const id=crypto.randomUUID();
            const timer=setTimeout(()=>{pending.delete(id);fail(Error("Studio host timeout"));},15000);
            pending.set(id,data=>{
              clearTimeout(timer);pending.delete(id);
              if(data.error) fail(Error(data.error));else ok(data.result);
            });
            port.postMessage({id,name,args});
          });
        }
      });
    }
    window.addEventListener("message",receive);
    parent.postMessage({type:"reidom:ready"},location.origin);
  });
}
