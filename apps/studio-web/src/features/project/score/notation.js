// Times are quarter-note beats in Reidom, integral sixteenth units in this print copy.
const xml = s => String(s).replace(/[\u0000-\u001f<>&"']/g, c => ({"<":"&lt;",">":"&gt;","&":"&amp;"}[c] || " "));
const tick = beat => Math.round(beat * 4);
const drums = t => /drum|snare|鼓|percussion/i.test([t.instrument_ref,t.role,t.name,t.track_id === "kit" ? "drums":""].join(" "));
export const isPiano=p=>!p.drums&&/钢琴|piano|disklavier/i.test(p.name+" "+p.instrument);
export function parts(project) {
  const groups = new Map(project.tracks.map(t=>[t.track_id,{id:t.track_id,name:t.name,instrument:t.instrument_ref,drums:drums(t),notes:[]}]));
  for(const c of project.clips) {
    const part=groups.get(c.track_id);
    if(!part) continue;
    for(const n of c.notes || []) {
      const start=Math.max(c.start_beats,n.start_beats,0);
      const end=Math.min(c.start_beats+c.duration_beats,n.start_beats+n.duration_beats);
      if(end>start && Number.isInteger(n.pitch) && n.pitch>=0 && n.pitch<=127)
        part.notes.push({start:tick(start),end:Math.max(tick(start)+1,tick(end)),pitch:n.pitch});
    }
  }
  return [...groups.values()].filter(p=>p.notes.length);
}

function keyInfo(key) {
  const [root,mode]=(key||"").split(" ");
  const circle=(mode==="minor"?"Ab Eb Bb F C G D A E B F# C# G# D# A#":"Cb Gb Db Ab Eb Bb F C G D A E B F# C#").split(" ");
  const index=circle.indexOf(root);
  const fifths=index<0?0:index-7;
  const sign=fifths<0?"f":"s";
  const altered=(fifths<0?"beadgcf":"fcgdaeb").slice(0,Math.abs(fifths));
  return {sig:fifths?Math.abs(fifths)+sign:"0",sign,altered};
}

const drumMap={35:0,36:0,37:4,38:4,39:4,40:4,41:1,43:2,45:3,47:5,48:6,50:7,42:8,44:-1,46:8,49:10,51:9,52:10,53:9,55:10,57:10,59:9};
function noteXml(p,key,accidentals,percussion,tie,duration) {
  if(percussion) {
    const cross=[37,42,44,46,49,51,52,53,55,57,59].includes(p);
    return '<note loc="'+(drumMap[p]??4)+'" '+duration+(cross?' head.shape="x"':'')+'/>';
  }
  const names=key.sign==="f"?"c df d ef e f gf g af a bf b":"c cs d ds e f fs g gs a as b";
  let [name,sign="n"]=names.split(" ")[p%12];
  let octave=Math.floor(p/12)-1;
  const id=name+octave;
  const prev=accidentals.get(id)??(key.altered.includes(name)?key.sign:"n");
  accidentals.set(id,sign);
  return '<note pname="'+name+'" oct="'+octave+'" '+duration+(prev!==sign?' accid="'+sign+'"':'')+(tie?' tie="'+tie+'"':'')+'/>';
}

function layer(events,bar,key,percussion) {
  const accidentals=new Map();
  const hits=[];
  for(let i=bar.start;i<bar.end;i++) {
    const active=events.get(i);
    const pitches=active?[...active.keys()].sort((a,b)=>a-b):[];
    let count=1;
    while(i+count<bar.end && count<16) {
      const next=events.get(i+count);
      if((next?.size||0)!==pitches.length || pitches.some(p=>!next.has(p)||next.get(p)===i+count))break;
      count++;
    }
    const pos=i-bar.start+bar.offset;
    const len=[16,12,8,6,4,3,2,1].find(n=>n<=count && (pos%4===0 || (n<=4-pos%4 && (pos%2===0 || n===1))));
    const dot=[3,6,12].includes(len);
    const dur='xml:id="rdn-'+i+'-'+len+'-'+bar.staff+'" dur="'+(16/len*(dot?1.5:1))+'"'+(dot?' dots="1"':'');
    const notes=pitches.map(p=>{
      const before=active.get(p)<i, after=events.get(i+len)?.get(p)===active.get(p);
      return noteXml(p,key,accidentals,percussion,before?(after?"m":"t"):(after?"i":""),pitches.length===1?dur:"");
    });
    const token=!notes.length?'<rest '+dur+'/>':notes.length===1?notes[0]:'<chord '+dur+'>'+notes.join("")+'</chord>';
    hits.push({token,beam:notes.length && len<4?Math.floor(pos/4):-1});
    i+=len-1;
  }
  if(hits.every(h=>h.token.startsWith("<rest")))return "<mRest/>";
  return hits.map(({beam,token},i)=>{
    const left=beam>=0 && hits[i-1]?.beam===beam, right=beam>=0 && hits[i+1]?.beam===beam;
    return (!left&&right?"<beam>":"")+token+(left&&!right?"</beam>":"");
  }).join("");
}

function timeline(notes,drum) {
  const events=new Map();
  const ordered=[...notes].sort((a,b)=>a.start-b.start);
  const hits=drum?new Set(ordered.map(n=>n.start)):null;
  for(const n of ordered) {
    const stop=drum?n.start+(n.start%2||hits.has(n.start+1)?1:2):n.end;
    for(let i=n.start;i<stop;i++) {
      if(!events.has(i))events.set(i,new Map());
      events.get(i).set(n.pitch,n.start);
    }
  }
  return events;
}

export function pickupLength(project) {
  const [first,next]=project.sections||[];
  const meter=project.time_signatures?.[0]||{numerator:4,denominator:4};
  const bar=16*meter.numerator/meter.denominator;
  const length=tick(first?.duration_beats);
  return first?.start_beats===0 && length>0 && length<bar &&
    tick(next?.start_beats)===length && tick(next?.duration_beats)%bar===0 ? length : 0;
}

export function scoreMEI(parts, {tempo_map,time_signatures,key_signature,pickup,chords=[]}, piano, title, bars=[]) {
  const notes=parts.flatMap(p=>p.notes);
  const end=notes.reduce((max,n)=>Math.max(max,n.end),0);
  if(!notes.length || end>16384 || parts.length>16 || notes.length>40000 ||
     notes.reduce((sum,n)=>sum+n.end-n.start,0)>400000) throw Error("Score size: 1–16 tracks, ≤ 1024 × 4/4, ≤ 40000 notes");
  const key=keyInfo(key_signature);
  const staves=piano?[{notes:notes.filter(n=>n.pitch>=60)},{notes:notes.filter(n=>n.pitch<60)}]:parts;
  const grids=staves.map(s=>timeline(s.notes,s.drums));
  const defs=staves.map((s,i)=>{
    const low=piano?i===1:s.notes.filter(n=>n.pitch<55).length>s.notes.length/2;
    const clef=s.drums?'perc':low?'F':'G';
    const name=String(s.name||"").split(" · ")[0];
    const label=xml([...name].slice(0,12).join(""));
    return '<staffDef n="'+(i+1)+'" lines="5" clef.shape="'+clef+'" clef.line="'+(s.drums?3:low?4:2)+'" keysig="'+(s.drums?"0":key.sig)+'">'+
      (piano?"":'<label>'+label+'</label><labelAbbr>'+xml([...String(s.name)].slice(0,4).join(""))+'</labelAbbr>')+'</staffDef>';
  }).join("");
  const meters=time_signatures?.length?time_signatures:[{numerator:4,denominator:4,start_beats:0}];
  const tempos=tempo_map?.length?tempo_map:[{start_beats:0,bpm:120}];
  const harmony=chords.filter(c=>c.duration_beats>0 && c.start_beats>=0 && c.name)
    .sort((a,b)=>a.start_beats-b.start_beats);
  let chordIndex=0;
  let body="",number=0,previous;
  for(let start=0;start<end;){
    const m=meters.findLast(x=>tick(x.start_beats)<=start)||meters[0];
    const size=16*m.numerator/m.denominator;
    if(!Number.isInteger(size)||size<1||size>256||++number>2048)throw Error("Unsupported meter / score length");
    const change=meters.find(x=>tick(x.start_beats)>start);
    const stop=Math.min(start+size,change?tick(change.start_beats):Infinity,!start&&pickup?pickup:Infinity);
    if(m!==previous) {
      body+='<scoreDef meter.count="'+m.numerator+'" meter.unit="'+m.denominator+'">'+
        (!previous?'<staffGrp symbol="'+(piano?"brace":"bracket")+'" bar.thru="'+piano+'">'+defs+'</staffGrp>':"")+'</scoreDef>';
      if(!previous)body+="<section>";
      previous=m;
    }
    bars.push(start);
    body+='<measure xml:id="rdm-'+start+'" n="'+(pickup?number-1:number)+'"'+(stop-start<size?' metcon="false"':'')+'>';
    grids.forEach((events,i)=>{
      body+='<staff n="'+(i+1)+'"><layer n="1">'+layer(events,{start,end:stop,staff:i,offset:!start&&pickup?size-stop:0},key,staves[i].drums)+'</layer></staff>';
    });
    for(const t of tempos) {
      const at=tick(t.start_beats);
      if(at>=start&&at<stop)body+='<tempo staff="1" tstamp="'+(1+(at-start)*m.denominator/16)+'" place="above">♩ = '+Number(t.bpm.toFixed(1))+'</tempo>';
    }
    while(chordIndex<harmony.length && harmony[chordIndex].start_beats*4<stop){
      const c=harmony[chordIndex++];
      const at=c.start_beats*4;
      const stamp=1+(at-start)*m.denominator/16;
      const id="rdh-"+at+"-"+c.duration_beats*4+"-"+chordIndex;
      body+='<harm xml:id="'+id+'" staff="'+staves.length+'" place="below" tstamp="'+stamp+'">'+xml(c.name)+'</harm>';
    }
    body+="</measure>";
    start=stop;
  }
  return '<mei xmlns="http://www.music-encoding.org/ns/mei" meiversion="5.0"><meiHead><fileDesc><titleStmt><title>'+xml(title)+'</title></titleStmt><pubStmt/></fileDesc></meiHead><music><body><mdiv><score>'+body+'</section></score></mdiv></body></music></mei>';
}
