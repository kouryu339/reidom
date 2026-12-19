import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFile,readFile} from 'node:fs/promises';

// Called from test-cli-mcp.mjs with an isolated, authenticated MCP workspace.
export async function audioChecks(root,tool) {
  const tone=async (name,frequency,amp=.15,start=0,rate=16000)=>{
    const data=Buffer.alloc(44+2*rate);
    for(const [at,text] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']]) data.write(text,at);
    for(const [at,num] of [[4,data.length-8],[16,16],[24,rate],[28,rate*2],[40,data.length-44]]) data.writeUInt32LE(num,at);
    for(const [at,num] of [[20,1],[22,1],[32,2],[34,16]]) data.writeUInt16LE(num,at);
    for(let i=Math.round(rate*start);i<rate;i++)
      data.writeInt16LE(Math.round(32767*amp*Math.sin(2*Math.PI*frequency*i/rate)),44+i*2);
    const file=join(root,name+'.wav');
    await writeFile(file,data);
    return file;
  };
  const path=await tone('lead',440),reference=await tone('original',440,.2,0,44100);
  const review=(args,fail=false)=>tool('audio_review',args,fail);
  const same=await review({path,reference});
  assert.equal(same.comparison.comparable_windows,20);
  assert.equal(same.comparison.pitch_evidence,'available');
  assert.equal(same.comparison.pitch_coverage,1);
  assert.deepEqual(same.comparison.listen,{});
  const off=await review({path:await tone('late',466.16,.15,.15),reference});
  assert(off.comparison.listen.pitch_difference.windows>=15);
  assert.equal(off.comparison.listen.missing_activity.windows,3);
  assert.equal(off.comparison.listen.onset_offset.examples[0].evidence.render_minus_reference_ms,150);
  const octave=await review({path,reference:await tone('octave',880)});
  assert.equal(octave.comparison.listen.octave_difference.windows,20);
  const collision=await review({path,backing:await tone('loud',440,.6)});
  assert.equal(collision.comparison.listen.possible_masking.windows,20);
  assert.deepEqual((await review({path,backing:await tone('low',100,.6)})).comparison.listen,{});
  const silent=await tone('silent',0);
  const noVoice=await review({path,reference:silent});
  assert.equal(noVoice.comparison.listen.extra_activity.windows,20);
  assert.equal(noVoice.other.integrated_lufs,null);
  assert.equal(noVoice.comparison.comparable_windows,0);
  assert.equal(noVoice.comparison.pitch_evidence,'none');
  const partial=await review({path,reference:await tone('short',440,.15,.75)});
  assert.equal(partial.comparison.pitch_evidence,'limited');
  assert.equal(partial.comparison.pitch_coverage,.25);
  await review({path,reference,backing:path},true);
  await review({path:'relative.wav'},true);
  await review({path:join(root,'missing.wav')},true);
  await review({path,method:'document.edit'},true);
  console.log('PASS: isolated melody comparison, time, octave, missing/extra, masking, silence and invalid inputs');
  return {path,reference,same};
}

export async function scoreChecks(root,cli,source) {
  const doc=structuredClone(source);
  const p=doc.project,t=p.tracks[0],c=p.clips[0];
  p.clips=[c];
  t.instrument_ref='starter.flute';
  c.duration_beats=40;
  p.tempo=120;
  const note=(id,pitch,start,duration,voice)=>({note_id:id,pitch,start_beats:start,duration_beats:duration,
    velocity:96,channel:1,...voice?{performance:{voice_id:voice}}:{}});
  const file=join(root,'review-only.reidom');
  const check=async()=>{
    const bytes=JSON.stringify(doc);
    await writeFile(file,bytes);
    const r=JSON.parse(cli('review',file));
    assert.equal(await readFile(file,'utf8'),bytes);
    return r;
  };
  p.chords=[{id:'first',name:'C/E',start_beats:0,duration_beats:4},
    {id:'next',name:'G7',start_beats:4,duration_beats:4}];
  c.notes=[note('low',20,0,1),note('long',66,1,32)];
  let r=await check();
  assert.equal(r.chord_source,'declared');
  assert.equal(r.harmony.progression[1].root_motion_up,7);
  assert.equal(r.tracks[0].counts.unmapped_sample_key,1);
  assert.equal(r.tracks[0].counts.breath_window,1);
  assert.equal(r.tracks[0].counts.sustained_non_chord,2);
  t.instrument_ref='bass';
  c.notes=[note('bass',48,0,1)];
  assert.equal((await check()).tracks[0].counts.slash_bass_mismatch,1);
  t.instrument_ref='piano';
  p.chords=[];
  c.notes=[note('c',60,0,1),note('e',64,0,1),note('g',67,0,1)];
  r=await check();
  assert.equal(r.harmony.progression[0].name,'C');
  assert.equal(r.tracks[0].finding_count,0);
  c.notes=[note('a1',60,0,.5,'a'),note('b1',67,0,.5,'b'),note('a2',76,.5,.5,'a'),note('b2',62,.5,.5,'b')];
  r=await check();
  assert.equal(r.tracks[0].counts.voice_crossing,1);
  assert.equal(r.tracks[0].counts.rapid_leap,1);
  t.instrument_ref='starter.drums';
  assert.deepEqual((await check()).harmony.progression,[]);
  console.log('PASS: playability, harmony, explicit inversion, crossing, leaps, percussion and read-only review');
}
