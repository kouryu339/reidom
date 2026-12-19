import { spawn } from 'node:child_process';
import net from 'node:net';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const directory = await mkdtemp(path.join(tmpdir(), 'reidom-document-test-'));
const port = 47129;
const engine = spawn(path.join(root, 'build/engine-ninja/reidom-engine_artefacts/Release/reidom-engine.exe'), ['--port',String(port)], {
  env: {...process.env, REIDOM_DOCUMENT_DIR: directory}, windowsHide: true,
});
const call = (request) => new Promise((resolve,reject) => {
  const socket = net.createConnection({host:'127.0.0.1',port}, () => socket.end(JSON.stringify(request)+'\n'));
  let text=''; socket.setTimeout(10000,()=>socket.destroy(new Error('timeout')));
  socket.on('data',chunk=>text+=chunk); socket.on('error',reject);
  socket.on('end',()=>{try {resolve(JSON.parse(text));} catch(error) {reject(error);}});
});
const doc = async()=> (await call({method:'document.get'})).result;
const edit = async (d, changes) => call({method:'document.edit',project_id:d.project_id,expected_revision:d.revision,
  edit_epoch:d.edit_epoch,request_id:randomUUID(),reason:'Integration verification',changes});
const user = async(type,payload) => {const d=await doc(); return call({method:'command.apply',command:{schema:'reidom-command/v2',project_id:d.project_id,
  base_revision:d.revision,command_id:randomUUID(),idempotency_key:randomUUID(),source:'user',type,payload}});};
try {
  await new Promise((resolve,reject)=>{engine.stdout.on('data',chunk=>{if(String(chunk).includes('ready'))resolve();}); engine.once('exit',code=>reject(new Error('engine exited '+code)));});
  const initial=await doc(); assert.equal(initial.mode,'ai');
  const snapshot = (await call({method:'snapshot.get'})).result;
  assert.equal(Object.hasOwn(snapshot, 'ai_snapshot'), false);
  assert.ok(Object.hasOwn(snapshot, 'ui_snapshot'));
  assert.deepEqual(initial.selection.note_ids, []);
  assert.equal((await user('tracks.add',{name:'blocked'})).ok,false);
  const added=await edit(initial,[
    {op:'upsert',target:'tracks',items:[{id:'guitar',name:'Interlude',instrument:'guitar'}]},
    {op:'upsert',target:'clips',items:[{id:'phrase',track_id:'guitar',name:'Phrase',start_beats:16,duration_beats:8,
      notes:[{id:'note',pitch:64,start_beats:16,duration_beats:1,velocity:90}]}]},
  ]);
  assert.equal(added.ok,true,JSON.stringify(added));
  let d=await doc(); assert.equal(d.song.tracks.length,1); assert.equal(d.song.clips[0].notes.length,1);
  const selected = await user('selection.set',{clip_ids:['phrase'],note_ids:['note']});
  assert.equal(selected.ok,true);
  d=await doc();
  assert.deepEqual(d.selection.clip_ids,['phrase']);
  assert.deepEqual(d.selection.note_ids,['note']);
  const invalid=await edit(d,[{op:'merge',target:'song',fields:{name:'must rollback'}},{op:'upsert',target:'notes',clip_id:'phrase',items:[{id:'note',pitch:128}]}]);
  assert.equal(invalid.ok,false); assert.deepEqual(await doc(),d);
  const changed=await edit(d,[{op:'upsert',target:'notes',clip_id:'phrase',items:[{id:'note',pitch:67}]}]);
  assert.equal(changed.ok,true); d=await doc(); assert.equal(d.song.clips[0].notes[0].pitch,67);
  const originalNotes=structuredClone(d.song.clips[0].notes);
  assert.equal((await edit(d,[{op:'upsert',target:'clips',items:[{id:'phrase',duration_beats:16}]}])).ok,true);
  d=await doc(); assert.equal(d.song.clips[0].duration_beats,16);
  assert.deepEqual(d.song.clips[0].notes,originalNotes);
  assert.equal((await edit(d,[{op:'upsert',target:'notes',clip_id:'phrase',items:[
    {id:'continuation',pitch:69,start_beats:24,duration_beats:0.5,velocity:86},
  ]}])).ok,true);
  d=await doc(); assert.equal(d.song.clips[0].notes.length,2);
  assert.deepEqual(d.song.clips[0].notes.find(note=>note.id==='note'),originalNotes[0]);
  assert.equal((await call({method:'edit.mode',source:'user',mode:'manual'})).ok,true);
  assert.equal((await edit(await doc(),[{op:'merge',target:'song',fields:{name:'blocked'}}])).ok,false);
  const beforeResize=await doc();
  assert.equal((await user('clips.resize',{clip_ids:['phrase'],delta_beats:4})).ok,true);
  d=await doc(); assert.equal(d.song.clips[0].duration_beats,20);
  assert.deepEqual(d.song.clips[0].notes,beforeResize.song.clips[0].notes);
  assert.equal((await user('tracks.rename',{track_id:'guitar',name:'Manual name'})).ok,true);
  const stale=await doc();
  await call({method:'edit.mode',source:'user',mode:'ai'});
  assert.equal((await edit(stale,[{op:'merge',target:'song',fields:{name:'stale'}}])).ok,false);
  assert.equal((await user('transport.set_state',{playing:true})).ok,true);
  assert.equal((await user('transport.set_state',{playing:false})).ok,true);
  await call({method:'edit.mode',source:'user',mode:'manual'});
  const beforeUndo=await doc();
  assert.equal((await call({method:'history.undo'})).ok,true);
  const afterUndo=await doc(); assert.ok(afterUndo.revision>beforeUndo.revision);
  assert.equal(afterUndo.song.tracks[0].name,'Interlude');
  assert.equal((await call({method:'history.redo'})).ok,true);
  assert.equal((await doc()).song.tracks[0].name,'Manual name');
  const published=JSON.parse(await readFile(path.join(directory,'current.json'),'utf8'));
  assert.deepEqual(published,await doc());
  await call({method:'edit.mode',source:'user',mode:'ai'});
  const update = async performance => edit(await doc(),[{op:'upsert',target:'notes',clip_id:'phrase',items:[{id:'note',performance}]}]);
  const note = async () => (await doc()).song.clips[0].notes.find(n=>n.id==='note');
  const render = async name => {
    const output_path=path.join(directory,name+'.wav');
    let job=(await call({method:'project.render_wav',output_path,sample_rate:22050,bit_depth:16,
      start_beats:16,end_beats:18,tail_seconds:0})).result;
    for(let i=0;!job.complete && i<200;i++) {
      await new Promise(resolve=>setTimeout(resolve,25));
      job=(await call({method:'render.status',job_id:job.job_id})).result;
    }
    assert.equal(job.success,true,job.error);
    const bytes=await readFile(output_path);
    return bytes.subarray(bytes.indexOf('data')+8);
  };
  const plain=await render('plain');
  assert.ok(plain.some(v=>v));
  for(const performance of [{voice_id:' '},{transition_ms:201},{expression:[[1,1],[0,0]]},{gate:2},{pitch_bend:[[0,300]]},{unknown:true}]) {
    const before=await doc();
    assert.equal((await update(performance)).ok,false);
    assert.deepEqual(await doc(),before);
  }
  const performance={voice_id:'vn1',transition_ms:95,legato:true,glide_ms:85,vibrato:{delay_ms:80,rate_hz:5.5,depth_cents:24},
    expression:[[0,.65],[.6,1],[1,.45]],pitch_bend:[[0,-40],[1,0]]};
  const applied=await update(performance);
  assert.equal(applied.ok,true,JSON.stringify(applied.error));
  assert.deepEqual((await note()).performance,performance);
  assert.ok(!(await render('expressive')).equals(plain));
  const saved=(await call({method:'project.export_json'})).result.project;
  assert.ok((await update({})).ok);
  assert.equal((await note()).performance,undefined);
  assert.ok((await call({method:'project.import_json',source:'restore',project:saved})).ok);
  assert.deepEqual((await note()).performance,performance);
  await call({method:'edit.mode',source:'user',mode:'manual'});
  const edits=(await doc()).song.clips[0].notes.map(n=>({note_id:n.id,start_beats:n.start_beats,
    duration_beats:n.duration_beats,velocity:n.velocity,performance:{gate:.48}}));
  assert.ok((await user('notes.batch_update',{clip_id:'phrase',edits})).ok);
  assert.deepEqual((await note()).performance,{gate:.48});
  assert.ok((await call({method:'history.undo'})).ok);
  assert.deepEqual((await note()).performance,performance);
  await call({method:'edit.mode',source:'user',mode:'ai'});
  const pair = async (first,second) => {
    const result=await edit(await doc(),[{op:'upsert',target:'notes',clip_id:'phrase',items:[
      {id:'note',performance:first},{id:'continuation',start_beats:17,performance:second}]}]);
    assert.equal(result.ok,true,JSON.stringify(result.error));
  };
  await pair({},{});
  const reference=await render('reference');
  const wind={voice_id:'flute',legato:true,transition_ms:50};
  await pair(wind,{...wind,voice_id:'oboe'});
  assert.ok((await render('separate')).equals(reference),'no cross-voice fade');
  await pair(wind,wind);
  const shortFade=await render('wind');
  await pair({...wind,ending:'breath'},wind);
  assert.ok(!(await render('breath')).equals(shortFade),'breath separates adjacent notes');
  assert.ok(!shortFade.equals(reference),'connected phrase');
  await pair(wind,{...wind,transition_ms:115});
  assert.ok(!(await render('long')).equals(shortFade),'destination transition time');
  for(const [name,first,second] of [
    ['legato',{legato:true},{legato:true}],['slide',{},{glide_ms:85}],
    ['vibrato',{vibrato:{delay_ms:60}},{}],['expression',{expression:[[0,.25],[1,1]]},{}],
    ['gate',{gate:.48},{}],['sustain',{sustain_beats:.25},{}],
    ['pressure',{aftertouch:[[0,.1],[1,1]]},{}],['modulation',{modulation:[[0,.4]]},{}],
    ['bend',{pitch_bend:[[0,-80],[1,0]]},{}]
  ]) {
    await pair(first,second);
    assert.ok(!(await render(name)).equals(reference),name);
  }
  await pair({},{});
  assert.ok((await render('reset')).equals(reference),'reset restores identical PCM');
  const map=[{name:'arco',key:12},{name:'pizz',key:13}];
  const curves=[{voice_id:'wind',expression:[{beat:0,gain:.4},{beat:4,gain:1}],dynamics:[]}];
  const mix=await edit(await doc(),[
    {op:'merge',target:'song',fields:{master:{limiter:true,bus_gains:[1,.7,.8,1]}}},
    {op:'upsert',target:'tracks',items:[{id:'guitar',bus:2,room_send:.1,articulation_map:map,voice_curves:curves,monophonic:true}]}
  ]);
  assert.ok(mix.ok,JSON.stringify(mix.error));
  const mixed=(await doc()).song;
  assert.deepEqual(mixed.tracks[0].articulation_map,map);
  assert.equal(mixed.tracks[0].bus,2);
  assert.equal(mixed.tracks[0].monophonic,true);
  assert.deepEqual(mixed.tracks[0].voice_curves,curves);
  for(const fields of [{monophonic:1},{voice_curves:[...curves,...curves]},
      {voice_curves:[{voice_id:'wind',expression:[{beat:1,gain:1.2}]}]}])
    assert.equal((await edit(await doc(),[{op:'upsert',target:'tracks',items:[{id:'guitar',...fields}]}])).ok,false);
  assert.equal(mixed.master.limiter,true);
  assert.deepEqual(mixed.master.bus_gains,[1,.7,.8,1]);
  assert.equal((await edit(await doc(),[{op:'upsert',target:'tracks',items:[{id:'guitar',articulation_map:[...map,map[0]]}]}])).ok,false);
  assert.deepEqual((await doc()).song,mixed);
  await call({method:'edit.mode',source:'user',mode:'manual'});
  const fx=[{}, {compressor:{enabled:true,ratio:4}}, {}, {}];
  assert.ok((await user('master.set_state',{bus_effects:fx,room_return:.35,room_size:.7})).ok);
  const masterMix=(await doc()).song.master;
  assert.equal(masterMix.bus_effects[1].compressor.ratio,4);
  assert.equal(masterMix.room_return,.35);
  for(const patch of [{room_size:2},{bus_effects:[{},{},{}, {eq:{bogus:1}}]},{bus_effects:[{}]}])
    assert.equal((await user('master.set_state',patch)).ok,false);
  assert.deepEqual((await doc()).song.master,masterMix);
  const voiceState=state=>user('routes.set_state',{track_id:'guitar',state});
  assert.ok((await voiceState({room_send:.5})).ok);
  assert.equal((await doc()).song.tracks[0].bus,2);
  assert.equal((await voiceState({bus:5})).ok,false);
  assert.ok((await voiceState({monophonic:false})).ok);
  assert.deepEqual((await doc()).song.tracks[0].voice_curves,curves);
  assert.ok((await voiceState({voice_curves:[{...curves[0],voice_id:""}]})).ok);
  assert.equal((await doc()).song.tracks[0].voice_curves[0].voice_id,"");
  assert.equal((await voiceState({voice_curves:[...curves,...curves],monophonic:true})).ok,false);
  assert.equal((await doc()).song.tracks[0].monophonic,false);
  assert.ok((await voiceState({voice_curves:curves,monophonic:true})).ok);
  const inserted=await user('clips.insert_time',{track_id:'guitar',at_beats:0,duration_beats:2});
  assert.ok(inserted.ok,JSON.stringify(inserted.error));
  assert.deepEqual((await doc()).song.tracks[0].voice_curves[0].expression,
    [{beat:0,gain:.4},{beat:2,gain:.4},{beat:6,gain:1}]);
  assert.ok((await call({method:'history.undo'})).ok);
  assert.deepEqual((await doc()).song.tracks[0].voice_curves,curves);
  await call({method:'edit.mode',source:'user',mode:'ai'});
  const fixture=[60,64,67,62,65].map((pitch,i)=>({id:'x'+i,pitch,velocity:75,channel:1,
    start_beats:32+Math.max(0,i-2)*.5,duration_beats:.4,performance:{voice_id:i===1?'b':'a',expression:[[0,.7],[1,1]]}}));
  assert.ok((await edit(await doc(),[{op:'upsert',target:'clips',items:[{id:'tx',name:'Transform',track_id:'guitar',
    start_beats:32,duration_beats:4,notes:fixture}]}])).ok);
  const tx=(fields,ids=fixture.map(n=>n.id))=>({op:'transform',target:'notes',clip_id:'tx',ids,fields});
  const notes=async()=>(await doc()).song.clips.find(c=>c.id==='tx').notes;
  const run=async change=>{
    const result=await edit(await doc(),[change]);
    assert.ok(result.ok,JSON.stringify(result.error));
    const changed=await notes();
    await call({method:'edit.mode',source:'user',mode:'manual'});
    assert.ok((await call({method:'history.undo'})).ok);
    await call({method:'edit.mode',source:'user',mode:'ai'});
    return changed;
  };
  const stable=await notes();
  const human=tx({kind:'humanize',seed:20,timing_beats:.025,velocity_range:7});
  const firstPass=await run(human);
  assert.notDeepEqual(firstPass,stable);
  assert.deepEqual(await run(human),firstPass);
  assert.deepEqual((await run(tx({kind:'velocity_ramp',from:40,to:100}))).map(n=>n.velocity),[40,40,40,70,100]);
  assert.equal((await run(tx({kind:'strum',direction:'up',spread_beats:.125})))[2].start_beats,32.125);
  assert.equal((await run(tx({kind:'swing',grid_beats:.5,ratio:.625,strength:1})))[3].start_beats,32.625);
  assert.equal((await run(tx({kind:'groove',grid_beats:.5,offsets:[0,-.125],strength:.5})))[3].start_beats,32.4375);
  const joined=await run(tx({kind:'legato',max_gap_beats:.2},['x3','x4']));
  assert.equal(joined[3].duration_beats,.5);
  assert.equal(joined[4].performance.legato,true);
  assert.deepEqual(joined[3].performance.expression,stable[3].performance.expression);
  assert.deepEqual(await notes(),stable);
  for(const bad of [tx({...human.fields,unknown:0}),tx(human.fields,['missing']),tx(human.fields,['x0','x0']),
      tx({kind:'strum',spread_beats:.5,direction:'down'})]){
    const before=await doc();
    assert.equal((await edit(before,[human,bad])).ok,false);
    assert.deepEqual(await doc(),before);
  }
  await call({method:'edit.mode',source:'user',mode:'manual'});
  const {clip_id,ids,fields}=human;
  assert.ok((await user('notes.transform',{clip_id,ids,fields})).ok);
  assert.deepEqual(await notes(),firstPass);
  console.log('PASS: deterministic transforms, strum, groove, swing, ramp, legato, undo, atomic rejection and CLI parity');
  console.log('PASS: 9 isolated performance renders and bit-identical reset');
  console.log('PASS: performance validation, WAV difference, JSON restore, manual batch and undo');
  console.log('PASS: atomic JSON creation/update/rollback; extension/continuation/manual resize preserve original notes; manual/AI exclusion; stale epoch rejection; read-only playback; undo/redo; published document');
} finally { await call({method:'engine.shutdown'}).catch(()=>{}); engine.kill(); }
