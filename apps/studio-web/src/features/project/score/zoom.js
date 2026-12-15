import {t,onLocaleChange} from "../../../shared/i18n.js";

export function bindScoreZoom(view,paper){
  const [minus,reset,plus]=view.querySelectorAll(".score-zoom button");
  const key="reidom.score.zoom";
  let zoom=100;
  try {zoom=Number(localStorage.getItem(key))||100;} catch {}
  function apply(value,point){
    const svg=paper.firstElementChild;
    const before=svg?.getBoundingClientRect();
    const port=paper.getBoundingClientRect();
    // Preserve staff labels and the first system when zooming from the page origin.
    const x=point?.clientX??port.left+(paper.scrollLeft ? paper.clientWidth/2 : 0);
    const y=point?.clientY??port.top+(paper.scrollTop ? paper.clientHeight/2 : 0);
    zoom=Math.max(50,Math.min(300,Math.round(value)));
    paper.style.setProperty("--score-width",zoom+"%");
    reset.textContent=zoom+"%";
    minus.disabled=zoom<=50;
    plus.disabled=zoom>=300;
    if(before?.width && before.height){
      const after=svg.getBoundingClientRect();
      paper.scrollLeft+=after.left+(x-before.left)*after.width/before.width-x;
      paper.scrollTop+=after.top+(y-before.top)*after.height/before.height-y;
    }
  }
  function change(delta,point){
    apply(delta?zoom+delta:100,point);
    try {localStorage.setItem(key,String(zoom));}catch {}
  }
  function translate(){
    for(const [el,label,shortcut] of [[minus,"rollZoomOut","−"],[reset,"scoreFit","0"],[plus,"rollZoomIn","+"]]){
      el.title=t(label)+" · Ctrl+"+shortcut;
      el.setAttribute("aria-label",t(label));
    }
    paper.setAttribute("aria-label",t("sheetView"));
  }
  translate();onLocaleChange(translate);apply(zoom);
  minus.onclick=()=>change(-10);
  plus.onclick=()=>change(10);
  reset.onclick=()=>change(0);
  paper.addEventListener("wheel",e=>{
    if(!(e.ctrlKey||e.metaKey)||!e.deltaY)return;
    e.preventDefault();
    change(-Math.sign(e.deltaY)*10,e);
  },{passive:false});
  window.addEventListener("keydown",e=>{
    if(view.hidden||!(e.ctrlKey||e.metaKey)||e.altKey||document.querySelector("dialog[open]")||
       e.target.closest?.("input,select,textarea,[contenteditable=true]"))return;
    const delta={"+":10,"=":10,"-":-10,"0":0}[e.key];
    if(delta===undefined)return;
    e.preventDefault();change(delta);
  });
}
