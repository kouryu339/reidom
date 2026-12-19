import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFile, readFile, rename, mkdir, copyFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { readSampleFile } from "../apps/studio-web/src/features/audio/sample-picker.js";

// Run through test-sound-packs.mjs --local --formats (ffmpeg and tar are fixture tools only).
export async function testFormats({rpc,reply,apply,root,track,clip,read}) {
  const path=name=>join(root,name);
  const run=(exe,...args)=>execFileSync(exe,args,{cwd:root,windowsHide:true});
  const load=name=>rpc({method:"sources.import",path:path(name)});
  for(const name of ["soft.wav","hard note.flac","tone.aiff","tone.ogg"]) {
    run("ffmpeg","-loglevel","error","-f","lavfi","-i",
      "sine=frequency="+(name==="soft.wav"?220:660)+":sample_rate=22050:duration=0.4",name);
  }
  const bind=async name=>{
    const bank=await load(name);
    assert.equal(bank.id,(await load(name)).id);
    assert((await rpc({method:"sources.list"})).sources.some(s=>s.id===bank.id));
    await apply("tracks.set_instrument",{track_id:track.track_id,instrument:"soundfont",
      soundfont:{pack_id:bank.id,preset:0}});
    assert.equal((await read()).tracks.find(t=>t.track_id===track.track_id).soundfont.pack_missing,false);
    const output=path(name+".test.wav");
    let render=await rpc({method:"project.render_wav",output_path:output,sample_rate:22050,bit_depth:16,
      start_beats:0,end_beats:1,tail_seconds:0});
    for(let i=0;!render.complete && i<120;i++) {
      await delay(100);
      render=await rpc({method:"render.status",job_id:render.job_id});
    }
    assert(render.success,render.error);
    const pcm=await readFile(output);
    assert(pcm.subarray(pcm.indexOf("data")+8).some(x=>x!==0),name);
    console.log("rendered",name);
  };
  for(const file of ["tone.aiff","hard note.flac","soft.wav"]) {
    const sampler=await readSampleFile(new File([await readFile(path(file))],file),60);
    await apply("tracks.set_instrument",{track_id:track.track_id,instrument:"sampler",sampler});
    await bind(file);
  }
  await writeFile(path("kit.dspreset"),'<DecentSampler><groups><group><sample path="tone.aiff" rootNote="60" loNote="56" hiNote="68"/></group></groups></DecentSampler>');
  await bind("kit.dspreset");
  await writeFile(path("multisample.xml"),'<multisample><sample file="tone.aiff"><key low="55" high="61" root="60"/></sample></multisample>');
  for (const [name,doc] of [["kit.dslibrary","kit.dspreset"],["kit.multisample","multisample.xml"]]) {
    run("tar","-acf",name+".zip",doc,"tone.aiff");
    await rename(path(name+".zip"),path(name));
    await bind(name);
  }
  await mkdir(path("sub"));
  for(const f of ["kit.dspreset","tone.aiff"]) await copyFile(path(f),path("sub/"+f));
  run("tar","-acf","nested.zip","sub");
  await rename(path("nested.zip"),path("nested.dslibrary"));
  await bind("nested.dslibrary");
  const ogg=await readFile(path("tone.ogg"));
  const bytes=(n,fields=[])=>{
    const b=Buffer.alloc(n);
    for(const [offset,value,width=2] of fields) b.writeUIntLE(value,offset,width);
    return b;
  };
  const chunk=(id,...parts)=>{
    const data=Buffer.concat(parts);
    return Buffer.concat([Buffer.from(id),bytes(4,[[0,data.length,4]]),data,bytes(data.length%2)]);
  };
  const list=(name,...parts)=>chunk("LIST",Buffer.from(name),...parts);
  await writeFile(path("one.sf3"),chunk("RIFF",Buffer.from("sfbk"),
    list("INFO",chunk("ifil",bytes(4,[[0,3]]))),list("sdta",chunk("smpl",ogg)),
    list("pdta",chunk("phdr",bytes(76,[[62,1]])),chunk("pbag",bytes(8,[[4,1]])),
      chunk("pgen",bytes(8,[[0,41]])),chunk("inst",bytes(44,[[42,1]])),
      chunk("ibag",bytes(8,[[4,1]])),chunk("igen",bytes(8,[[0,53]])),
      chunk("shdr",bytes(92,[[24,ogg.length-1,4],[36,22050,4],[40,60],[44,17]])))));
  await bind("one.sf3");
  const wavData=await readFile(path("soft.wav"));
  const fmt=wavData.indexOf("fmt ")+8, start=wavData.indexOf("data")+8;
  const instrument=program=>list("ins ",chunk("insh",bytes(12,[[0,1],[8,program]])),
    list("lrgn",list("rgn ",chunk("rgnh",bytes(12,[[2,127],[6,127]])),
      chunk("wlnk",bytes(12)),chunk("wsmp",bytes(20,[[0,20],[4,60]])),
      chunk("3lnk",bytes(172,[[0,1]])))));
  const dls=chunk("RIFF",Buffer.from("DLS "),chunk("colh",bytes(4,[[0,2]])),
    list("lins",instrument(0),instrument(10)),chunk("ptbl",bytes(12,[[0,8],[4,1]])),
    list("wvpl",list("wave",chunk("fmt ",wavData.subarray(fmt,fmt+16)),chunk("data",wavData.subarray(start)))));
  for(const ext of ["dls","gig"]) {
    await writeFile(path("synth."+ext),dls);
    assert.deepEqual((await load("synth."+ext)).presets.map(p=>p.id),[0,10]);
    await bind("synth."+ext);
  }
  const exs=(kind,body)=>{
    const header=bytes(84,[[3,kind,1],[4,body.length]]);
    header.write("TBOS",16);
    return Buffer.concat([header,body]);
  };
  const sample=bytes(676);
  sample.write("soft.wav",336);
  await writeFile(path("instrument.exs"),Buffer.concat([exs(0,bytes(128)),
    exs(1,bytes(104,[[1,60,1],[7,127,1]])),exs(3,sample)]));
  await bind("instrument.exs");
  for(const value of ["sample=../soft.wav","sample=missing.wav","sample=soft.wav seq_position=2","sample=soft.wav hikey=300",
    "sample=soft.wav loop_mode=one_shot group=3 off_by=4","sample=soft.wav group=3 off_by=3",
    "sample=soft.wav loop_mode=one_shot trigger=release","sample=soft.wav loop_mode=one_shot group=128 off_by=128"]) {
    await writeFile(path("invalid.sfz"),"<region> "+value);
    assert.equal((await reply({method:"sources.import",path:path("invalid.sfz")})).ok,false,value);
  }
  // Dense keys may exceed 24 regions, but not 24 candidates at the same velocity.
  await writeFile(path("invalid.sfz"),"<group> key=60 loop_mode=one_shot\n<region> sample=soft.wav group=3 off_by=3\n<region> sample=soft.wav");
  assert.equal((await reply({method:"sources.import",path:path("invalid.sfz")})).ok,false);
  const dense=Array.from({length:127},(_,i)=>
    "<region> lovel="+(i+1)+" hivel="+(i+1)+" sample="+(i<90?"soft.wav":"hard note.flac"));
  await writeFile(path("invalid.sfz"),"<group> key=C4\n"+"<region> sample=soft.wav\n".repeat(25));
  assert.equal((await reply({method:"sources.import",path:path("invalid.sfz")})).ok,false);
  await writeFile(path("层.sfz"),"<group> key=C4 ampeg_dynamic=1 volume=25\n"+dense.join("\n"));
  await bind("层.sfz");
  await rename(path("soft.wav"),path("moved.wav"));
  await rename(path("hard note.flac"),path("moved.flac"));
  await apply("notes.add",{clip_id:clip.clip_id,pitch:60,start_beats:1,duration_beats:1,velocity:110});
  await apply("notes.add",{clip_id:clip.clip_id,pitch:61,start_beats:2,duration_beats:1,velocity:110});
  const saved=(await rpc({method:"project.export_json"})).project;
  await rpc({method:"project.import_json",source:"restore",project:saved});
  const output=path("layers.wav");
  let job=await rpc({method:"project.render_wav",output_path:output,sample_rate:22050,bit_depth:16,start_beats:0,end_beats:3,tail_seconds:0});
  for(let i=0;!job.complete && i<120;++i){
    await delay(100);
    job=await rpc({method:"render.status",job_id:job.job_id});
  }
  assert(job.success,job.error);
  const wav=await readFile(output), off=wav.indexOf("data")+8;
  const beat=Math.round((wav.length-off)/12);
  const crossings=[0,1,2].map(b=>{
    let count=0;
    for(let p=off+4*b*beat+400;p<off+4*b*beat+16000;p+=4)
      if(wav.readInt16LE(p)<0 && wav.readInt16LE(p+4)>=0) ++count;
    return count;
  });
  console.log("crossings",crossings);
  assert(crossings[0]>25 && crossings[1]>2.8*crossings[0] && crossings[2]===0);
  console.log("PASS: sample imports, rejected paths, key and velocity layers after source removal and reopen");
  await writeFile(path("sub/art.sfz"),'<group> trigger=first\n<region> sample=moved.wav\n#include "joins.inc"');
  await writeFile(path("sub/joins.inc"),'<group> trigger=legato\n<region> sample=moved.flac');
  for(const invalid of ['#include "invalid.sfz"','#include "../outside.sfz"','#include "missing.inc"',
    '<region> sample=moved.wav ampeg_release=-1','<region> sample=moved.wav trigger=invalid',
    '<region> sample=moved.wav seq_length=0','<region> sample=moved.wav xfin_hicc1=128']) {
    await writeFile(path("invalid.sfz"),invalid);
    assert.equal((await reply({method:"sources.import",path:path("invalid.sfz")})).ok,false,invalid);
  }
  await writeFile(path("phrase.sfz"),'<global> pitch_keytrack=0 ampeg_release=0.12 loop_mode=loop_continuous loop_start=0 loop_end=8819\n#include "sub/art.sfz"');
  await bind("phrase.sfz");
  const probe=(await rpc({method:"project.export_json"})).project;
  const phrase=probe.clips.find(c=>c.clip_id===clip.clip_id);
  phrase.notes=[[0,.6],[.55,.5],[1.2,.4],[1.55,.6,2],[2.6,.5],[3.1,.5]].map(([start_beats,duration_beats,channel=1],i)=>({
    ...phrase.notes[0],note_id:"sfz"+i,pitch:60+i,start_beats,duration_beats,channel,
    ...(i>=4 ? {performance:{legato:true}} : {})
  }));
  await rpc({method:"project.import_json",source:"restore",project:probe});
  job=await rpc({method:"project.render_wav",output_path:path("phrase.wav"),sample_rate:22050,bit_depth:16,start_beats:0,end_beats:4,tail_seconds:0});
  for(let i=0;!job.complete && i<120;++i){
    await delay(100);
    job=await rpc({method:"render.status",job_id:job.job_id});
  }
  assert(job.success,job.error);
  const audio=await readFile(path("phrase.wav")), startFrame=audio.indexOf("data")+8;
  const pcm=i=>audio.readInt16LE(startFrame+4*i);
  const tones=[.1,.92,1.34,1.93,3.32].map(b=>{
    let count=0;
    for(let i=Math.round(b*beat), end=i+1102;i<end;i++)
      if(pcm(i)<0 && pcm(i+1)>=0) count++;
    return count*20;
  });
  console.log("SFZ Hz",tones);
  [220,660,220,220,660].forEach((hz,i)=>assert(Math.abs(tones[i]-hz)<=20));
  const peaks=[.02,.09,.15].map(t=>{
    const from=Math.round(3.6*beat+t*22050);
    return Math.max(...Array.from({length:220},(_,i)=>Math.abs(pcm(from+i))));
  });
  assert(peaks[0]>peaks[1] && peaks[1]>0 && peaks[2]===0,JSON.stringify(peaks));
  console.log("PASS: nested SFZ, first/legato, separate channels, release",peaks);
  // Same channel, overlapping parts. A continuation across clips must use the
  // legato layer; a separate voice and a repeated pitch must re-attack.
  const line={voice_id:"vn1",legato:true,transition_ms:75};
  for(const n of phrase.notes) {
    n.performance={...line};
    n.channel=1;
  }
  phrase.notes[1].performance.voice_id="vn2";
  phrase.notes[3].pitch=phrase.notes[2].pitch;
  const answer={...phrase,clip_id:"answer",start_beats:3.1,duration_beats:.9,notes:phrase.notes.splice(5)};
  phrase.duration_beats=3.1;
  probe.clips.push(answer);
  await rpc({method:"project.import_json",source:"restore",project:probe});
  job=await rpc({method:"project.render_wav",output_path:path("voices.wav"),sample_rate:22050,bit_depth:16,start_beats:0,end_beats:4,tail_seconds:0});
  for(let i=0;!job.complete && i<120;++i){
    await delay(100);
    job=await rpc({method:"render.status",job_id:job.job_id});
  }
  assert(job.success,job.error);
  const voices=await readFile(path("voices.wav"));
  const at=voices.indexOf("data")+8;
  for(const [b,target] of [[.92,220],[1.93,220],[3.36,660]]) {
    let count=0;
    for(let i=at+4*Math.round(b*beat),end=i+4*1102;i<end;i+=4)
      if(voices.readInt16LE(i)<0 && voices.readInt16LE(i+4)>=0) count++;
    assert(Math.abs(count*20-target)<=20,JSON.stringify({b,hz:count*20,target}));
  }
  console.log("PASS: same-channel voice isolation, re-bow, cross-clip legato");
  const {testPerformance}=await import("./test-performance-routing.mjs");
  await testPerformance({rpc,reply,path,run,load,track,clip,saved});
}
