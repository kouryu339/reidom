import { projectTimeline } from "../../shared/musical-time.js";

// Match the engine's denominator pulse, carrying left/right parity across meter changes.
export function pulseMap(signatures){
  let start=0, unit=1, count=0;
  const segments=(signatures||[]).map(s=>{
    const at=s.start_beats??0;
    count+=Math.round((at-start)/unit);
    start=at; unit=4/s.denominator;
    return {start,unit,count};
  });
  return beat=>{
    const s=segments.findLast(m=>m.start<=beat);
    return s?s.count+(beat-s.start)/s.unit:beat;
  };
}

export function createMetronome(button){
  const needle=button.querySelector(".metro-needle");
  const reduced=matchMedia("(prefers-reduced-motion: reduce)");
  let frame=0, clock, pulses, seconds, received, running=false;
  function draw(beat){
    const angle=26*Math.cos(Math.PI*pulses(beat));
    needle.style.transform="rotate("+angle.toFixed(2)+"deg)";
  }
  function stop(){
    if(frame)cancelAnimationFrame(frame);
    frame=0;
  }
  function animate(now){
    frame=0;
    // Never free-run if the host stops reporting playback.
    const elapsed=Math.max(0,now-received);
    if(!running||document.hidden||reduced.matches||elapsed>240)return;
    draw(clock.beatAtSeconds(seconds+elapsed/1000));
    frame=requestAnimationFrame(animate);
  }
  reduced.addEventListener("change",()=>{if(reduced.matches){stop();needle.style.transform="";}});
  document.addEventListener("visibilitychange",()=>{if(document.hidden)stop();});
  return (project,beat)=>{
    const transport=project.transport;
    const enabled=Boolean(transport?.metronome);
    running=enabled && transport.playing && !reduced.matches && !document.hidden;
    if(!running)stop();
    if(!enabled||reduced.matches){needle.style.transform="";return;}
    const next=projectTimeline(project);
    if(clock!==next){clock=next;pulses=pulseMap(project.time_signatures);}
    seconds=clock.secondsAt(beat);
    received=performance.now();
    if(!running)draw(beat);
    else if(!frame)frame=requestAnimationFrame(animate);
  };
}
