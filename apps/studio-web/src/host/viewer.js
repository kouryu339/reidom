// No dependencies: also inlined by export-web.
export function createViewer(target,initial){
 const root=document.createElement("section");
 root.style.cssText="font:14px system-ui;color:#203330;padding:20px;overflow:auto";
 target.replaceChildren(root);
 function update(project){
 const title=document.createElement("h2");
 title.textContent=project.name;
 root.replaceChildren(title);
 const end=Math.max(4,...project.clips.map(c=>c.start_beats+c.duration_beats));
 for(const track of project.tracks){
 const label=document.createElement("p");
 label.textContent=track.name+" · "+track.instrument_ref;
 const canvas=document.createElement("canvas");
 canvas.width=1800;canvas.height=128;canvas.style.cssText="width:100%;height:72px;background:#f1f5f4";
 const ctx=canvas.getContext("2d"),unit=canvas.width/end;
 for(const c of project.clips.filter(c=>c.track_id===track.track_id)){
 ctx.fillStyle="#d7ece5";ctx.fillRect(c.start_beats*unit,0,c.duration_beats*unit-1,128);
 ctx.fillStyle="#186651";
 for(const n of c.notes)ctx.fillRect(n.start_beats*unit,124-n.pitch*.96,Math.max(1,n.duration_beats*unit-1),4);
 }
 root.append(label,canvas);
 }
 }
 update(initial);
 return {update,destroy:()=>root.remove()};
}
