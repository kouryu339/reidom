import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {spawnSync} from "node:child_process";
import {readFile,writeFile} from "node:fs/promises";
import {setTimeout as delay} from "node:timers/promises";

// Run against an isolated native engine via test-sound-packs --local --formats.
export async function testPerformance({rpc,reply,path,run,load,track,clip,saved}) {
  const project=structuredClone(saved);
  const target=project.tracks.find(t=>t.track_id===track.track_id);
  const phrase=project.clips.find(c=>c.clip_id===clip.clip_id);
  const template=phrase.notes[0];
  const note=(beat,duration=.5,performance={})=>({...template,note_id:"p"+beat,
    start_beats:beat,duration_beats:duration,channel:1,pitch:60,velocity:100,performance});
  phrase.notes=[note(0),note(1),note(2)];
  target.pan=0;
  target.volume=.85;
  const bank=async text=>{
    await writeFile(path("test.sfz"),text);
    target.soundfont={pack_id:(await load("test.sfz")).id,preset:0};
  };
  let index=0;
  async function render() {
    await rpc({method:"project.import_json",source:"restore",project});
    const output_path=path("check-"+index++ +".wav");
    let job=await rpc({method:"project.render_wav",output_path,sample_rate:22050,bit_depth:16,start_beats:0,end_beats:3,tail_seconds:0});
    for(let i=0;!job.complete && i<300;i++) {
      await delay(process.env.REIDOM_DENSE_TEST ? 3 : 35);
      job=await rpc({method:"render.status",job_id:job.job_id});
    }
    assert(job.success,job.error);
    assert(Number.isFinite(job.peak_dbfs) && job.peak_dbfs>=job.rms_dbfs);
    const wav=await readFile(output_path);
    const data=wav.subarray(wav.indexOf("data")+8);
    const frame=(b,ch=0)=>data.readInt16LE(4*b+2*ch);
    function window(beat,ch=0) {
      const from=Math.round(data.length/12*beat);
      return Array.from({length:1102},(_,i)=>frame(from+i,ch));
    }
    return {data,window,job,peak:b=>Math.max(...window(b).map(Math.abs)),
      hz:b=>{
        const a=window(b), crossings=[];
        for(let i=1;i<a.length;i++) if(a[i-1]<0 && a[i]>=0) crossings.push(i);
        const frequency=22050*(crossings.length-1)/(crossings.at(-1)-crossings[0]);
        assert([220,660].some(f=>Math.abs(f-frequency)<5),String(frequency));
        return frequency<440?220:660;
      }};
  }
  run("ffmpeg","-loglevel","error","-f","lavfi","-i",
      "aevalsrc=0.25*sin(440*PI*t)|-0.25*sin(440*PI*t):s=22050:d=0.4","stereo.wav");
  await bank("<region> sample=stereo.wav");
  const dry=await render();
  const check=spawnSync("ffmpeg",["-hide_banner","-i",path("check-0.wav"),"-af","ebur128","-f","null","-"],{encoding:"utf8",windowsHide:true});
  assert.equal(check.status,0);
  const ref=Number(check.stderr.match(/Integrated loudness:\s+I:\s+(-?[\d.]+) LUFS/)?.[1]);
  assert(Math.abs(ref-dry.job.integrated_lufs)<.25,JSON.stringify({ref,measured:dry.job.integrated_lufs}));
  console.log("LUFS vs FFmpeg",dry.job.integrated_lufs,ref);
  assert(dry.peak(.1)>50);
  const right=dry.window(.1,1);
  assert(dry.window(.1).every((v,i)=>Math.abs(v+right[i])<3));
  target.bus=2;
  project.master={volume:1,mute:false,bus_gains:[1,0,1,1],limiter:true};
  assert.equal((await render()).peak(.1),0);
  project.master.bus_gains[1]=1;
  const limited=await render();
  assert.equal(limited.data.length,dry.data.length);
  assert.equal(limited.data.findIndex(x=>x),dry.data.findIndex(x=>x));
  project.master.bus_effects=[{},{eq:{enabled:true,low_gain_db:6,mid_gain_db:6,high_gain_db:6}},{},{}];
  assert((await render()).peak(.1)>1.8*limited.peak(.1));
  target.bus=3;
  assert((await render()).data.equals(limited.data),"group 2 EQ leaked into group 3");
  delete project.master.bus_effects;
  run("ffmpeg","-loglevel","error","-f","lavfi","-i",
    "aevalsrc=0.8*sin(PI*n/2+PI/4):s=22050:d=0.4","intersample.wav");
  await bank("<region> sample=intersample.wav");
  const isp=await render();
  assert(isp.job.true_peak_dbtp>isp.job.peak_dbfs+2,JSON.stringify(isp.job));
  const original=phrase.notes;
  phrase.notes=Array.from({length:48},(_,i)=>({...note(0),note_id:"hot"+i}));
  const hot=await render();
  assert(hot.job.true_peak_dbtp<=-.9 && hot.job.true_peak_dbtp>-2,JSON.stringify(hot.job));
  const measured=spawnSync("ffmpeg",["-hide_banner","-i",path("check-"+(index-1)+".wav"),
    "-af","ebur128=peak=true","-f","null","-"],{encoding:"utf8",windowsHide:true});
  assert.equal(measured.status,0);
  const external=Number(measured.stderr.match(/True peak:\s+Peak:\s+(-?[\d.]+) dBFS/)?.[1]);
  assert(Math.abs(external-hot.job.true_peak_dbtp)<.3,JSON.stringify({external,engine:hot.job.true_peak_dbtp}));
  console.log("PASS: separate group EQ, sample peak, true peak, FFmpeg",hot.job.peak_dbfs,hot.job.true_peak_dbtp,external);
  phrase.notes=original;
  target.room_send=.6;
  await bank("<region> sample=moved.wav");
  assert((await render()).peak(.75)>0);
  project.master.room_return=0;
  assert.equal((await render()).peak(.75),0);
  delete project.master.room_return;
  target.room_send=0;
  const invalid=structuredClone(project);
  invalid.master.bus_gains=[1,-1,1,1];
  assert.equal((await reply({method:"project.import_json",source:"restore",project:invalid})).ok,false);
  console.log("PASS: opposite stereo channels, bus mute, shared room, limiter latency and meters");
  await bank("<group> seq_length=2\n<region> seq_position=1 sample=moved.wav\n<region> seq_position=2 sample=moved.flac");
  const rr=await render();
  assert.deepEqual([.1,1.1,2.1].map(rr.hz),[220,660,220]);
  assert(rr.data.equals((await render()).data));
  await bank("<region> sample=moved.wav\n<region> trigger=release sample=moved.flac");
  assert.equal((await render()).hz(.68),660);
  target.articulation_map=[{name:"pizz",key:25},{name:"arco",key:24}];
  phrase.notes=[note(0,.5,{articulation:"arco"}),note(1,.5,{articulation:"pizz"})];
  await bank("<region> sw_last=24 sample=moved.wav\n<region> sw_last=25 sample=moved.flac");
  const art=await render();
  assert.deepEqual([.1,1.1].map(art.hz),[220,660]);
  console.log("PASS: deterministic round robin, release triggers and articulation map");
  await bank("<global> loop_mode=loop_continuous loop_crossfade=0.008 ampeg_decay=.08 ampeg_sustain=80\n<region> xfout_locc1=0 xfout_hicc1=127 sample=moved.wav\n<region> xfin_locc1=0 xfin_hicc1=127 sample=moved.flac");
  phrase.notes=[note(0,3,{dynamics:[[0,0],[.15,0],[.45,1],[1,1]]})];
  const dyn=await render();
  assert.deepEqual([.1,1.65].map(dyn.hz),[220,660]);
  phrase.notes=[note(0,3)];
  target.midi_events=[[0,1,127],[1,11,0],[2,11,127],[2,7,0]].map(([start_beats,cc,v])=>
    ({start_beats,data_base64:Buffer.from([176,cc,v]).toString("base64")}));
  const cc=await render();
  assert.equal(cc.hz(.1),660);
  assert.equal(cc.peak(1.1)+cc.peak(2.1),0);
  const release=cc.window(1);
  assert(release.slice(0,32).some(x=>Math.abs(x)>20),"CC11 should ramp down, not hard cut");
  assert(release.slice(120).every(x=>x===0),"5 ms ramp failed to settle");
  assert.equal(cc.peak(2.1),0);
  console.log("PASS: sustained dynamics, CC1 layer selection independent of CC7/11");
  target.midi_events=[];
  const line={voice_id:"wind"};
  phrase.notes=[note(0,1,line),note(1,1,line),note(2,1,{voice_id:"other"})];
  target.voice_curves=[{voice_id:"wind",
    dynamics:[{beat:0,gain:0},{beat:.4,gain:0},{beat:1,gain:1}],
    expression:[{beat:0,gain:1},{beat:1.3,gain:1},{beat:1.5,gain:0}]}];
  const curves=await render();
  assert.deepEqual([.1,1.1,2.1].map(curves.hz),[220,660,220]);
  assert.equal(curves.peak(1.7),0);
  target.voice_curves=[];
  await bank("<group> loop_mode=loop_continuous ampeg_release=.5\n<region> key=60 sample=moved.wav\n<region> key=72 sample=moved.flac");
  phrase.notes=[note(0,3),{...note(0,2),note_id:"highest",pitch:72},note(1,.4)];
  target.monophonic=true;
  target.midi_events=[{start_beats:0,data_base64:Buffer.from([176,64,127]).toString("base64")}];
  const solo=await render();
  assert.deepEqual([.1,1.1].map(solo.hz),[660,220]);
  assert.equal(solo.peak(2.7),0);
  target.monophonic=false;
  assert((await render()).peak(2.7)>0);
  console.log("PASS: cross-note voice curves, independent expression, highest-note priority, pedal and release cutoff");
  target.midi_events=[];
  await bank("<global> loop_mode=one_shot group=3 off_by=3\n<region> key=60 sample=moved.wav\n<region> key=61 sample=moved.flac");
  phrase.notes=[note(0,.0625),{...note(.3,.0625),pitch:61,velocity:1}];
  const hat=await render();
  assert.equal(hat.hz(.14),220);
  assert(hat.peak(.45)<hat.peak(.14)*.1);
  assert.equal(hat.peak(1.3),0);
  phrase.notes.push({...note(0,.0625),note_id:"simultaneous-hat"});
  const doubled=await render();
  assert(doubled.peak(.14)>hat.peak(.14)*1.6);
  assert(doubled.peak(.45)<hat.peak(.14)*.1);
  phrase.notes[1].channel=2;
  phrase.notes.pop();
  assert((await render()).peak(.45)>hat.peak(.14)*.7);
  console.log("PASS: one-shot tails survive note-off; hat choke isolated by channel");
  if(process.env.REIDOM_DENSE_TEST) {
    target.volume=.025;
    await bank("<group> loop_mode=loop_continuous seq_length=6\n"+
      Array.from({length:6},(_,i)=>[0,1].map(layer=>
        "<region> seq_position="+(i+1)+(layer?" xfin_locc1=0 xfin_hicc1=127":" xfout_locc1=0 xfout_hicc1=127")+
        " sample="+(layer?"moved.flac":"stereo.wav")).join("\n")).join("\n"));
    phrase.notes=Array.from({length:48},(_,i)=>({...note(0,3,{dynamics:[[0,.1],[1,.9]]}),
      note_id:"load"+i,pitch:48+i%24}));
    const times=[];
    let digest;
    for(let trial=0;trial<6;++trial) {
      const started=performance.now();
      const wav=await render();
      if(trial) times.push(Math.round(performance.now()-started));
      assert(wav.peak(.1)>0);
      const hash=createHash("sha256").update(wav.data).digest("hex");
      if(digest) assert.equal(hash,digest);
      digest=hash;
    }
    console.log("48 notes x 12 candidate layers, ms",times,"median",times.sort((a,b)=>a-b)[2],digest);
    project.master.mute=true;
    await rpc({method:"project.import_json",source:"restore",project});
    assert.equal((await rpc({method:"project.export_json"})).project.master.mute,true);
    const transport=async playing=>{
      const p=(await rpc({method:"snapshot.get"})).ui_snapshot.project;
      const id="dense-"+playing;
      await rpc({method:"command.apply",command:{schema:"reidom-command/v2",
        command_id:id,idempotency_key:id,project_id:p.project_id,base_revision:p.revision,
        edit_epoch:p.editing.edit_epoch,source:"user",type:"transport.set_state",
        payload:{playing,position_beats:0}}});
    };
    const before=await rpc({method:"audio.telemetry"});
    if(before.callback.budget_ms>0) {
      await transport(true);
      try {
        await delay(850);
        const after=await rpc({method:"audio.telemetry"});
        assert.equal(after.master_peak,0);
        assert(after.tracks.some(t=>t.track_id===target.track_id && t.peak>0));
        console.log("Muted live playback",after.callback,
          "new misses",after.callback.deadline_misses-before.callback.deadline_misses);
      } finally {
        await transport(false);
      }
    } else console.log("No active audio device; skipped live callback measurement");
  }
}
