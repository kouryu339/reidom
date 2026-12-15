import { PDFDocument } from "pdf-lib";

// Request one page at a time: only one SVG and print-resolution canvas are live.
export async function printScore(options,signal,progress){
  const pdf=await PDFDocument.create();
  pdf.setTitle(options.title);
  const canvas=document.createElement("canvas");
  canvas.width=2480; canvas.height=3508;
  const ctx=canvas.getContext("2d",{alpha:false});
  const worker=new Worker(new URL("./engrave.worker.js",import.meta.url),{type:"module"});
  const ask=message=>new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    const abort=()=>reject(signal.reason);
    signal.addEventListener("abort",abort,{once:true});
    worker.onerror=e=>reject(Error(e.message||"Verovio"));
    worker.onmessage=({data})=>{
      signal.removeEventListener("abort",abort);
      if(data.error)reject(Error(data.error)); else resolve(data);
    };
    worker.postMessage(message);
  });
  try{
    const {pages}=await ask(options);
    for(let page=1;page<=pages;page++){
      progress(page,pages);
      const {svg}=await ask({page});
      const img=new Image();
      img.src="data:image/svg+xml;charset=utf-8,"+encodeURIComponent(svg.replace("<svg ",'<svg width="2400" height="3168" '));
      await img.decode();
      ctx.fillStyle="white";ctx.fillRect(0,0,2480,3508);
      ctx.drawImage(img,40,196,2400,3168);
      ctx.fillStyle="#171c1b";
      ctx.font="600 57px 'Microsoft YaHei',sans-serif";
      ctx.fillText(options.title,106,130,1780);
      ctx.font="36px 'Microsoft YaHei',sans-serif";
      ctx.textAlign="right";
      ctx.fillText(options.caption,2374,130,460);
      ctx.fillText(page+" / "+pages,2374,3420);
      ctx.textAlign="left";ctx.fillText("Reidom",106,3420);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",.95));
      const image=await pdf.embedJpg(await blob.arrayBuffer());
      pdf.addPage([595.28,841.89]).drawImage(image,{width:595.28,height:841.89});
      await image.embed();
    }
    return new Blob([await pdf.save()],{type:"application/pdf"});
  }finally{worker.terminate();canvas.width=0;}
}
