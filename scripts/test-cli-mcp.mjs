// Run against a complete standalone distribution, with no Tauri connection file.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import {audioChecks,scoreChecks} from './test-review.mjs';

assert(process.argv[2], 'Pass the path to bin/reidom.exe');
const exe = resolve(process.argv[2]);
const root = await mkdtemp(join(tmpdir(), 'Reidom MCP '));
const args = ['mcp', '--workspace', root];
const env = {...process.env, APPDATA: join(root,'roaming'), LOCALAPPDATA: join(root,'local')};
const library = join(env.LOCALAPPDATA,'ai.reidom.console','models');
const fixtures = process.argv[3];
const uid = () => randomUUID().replaceAll('-', '');
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const creation = {name: '无头工程', request_id: uid()};
let edit;
async function session(restart) {
  const child = spawn(exe, args, {env, windowsHide: true, stdio: ['pipe','pipe','inherit']});
  const timer = setTimeout(() => child.kill(), 120000);
  const exit = once(child, 'close');
  const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
  let id = 0;
  const send = data => child.stdin.write(JSON.stringify({jsonrpc:'2.0', ...data})+'\n');
  async function rpc(method, params) {
    send({id: ++id, method, params});
    const line = await lines.next();
    assert(!line.done, 'MCP exited before '+method);
    const reply = JSON.parse(line.value);
    assert.equal(reply.id, id);
    assert(!reply.error, JSON.stringify(reply.error));
    return reply.result;
  }
  async function tool(name, values={}, fail=false) {
    const reply = await rpc('tools/call', {name, arguments:values});
    assert.equal(reply.isError, fail, name+': '+JSON.stringify(reply.structuredContent).slice(0, 400));
    return reply.structuredContent;
  }
  try {
    await rpc('initialize', {protocolVersion:'2025-06-18', capabilities:{}, clientInfo:{name:'test', version:'1'}});
    send({method:'notifications/initialized'});
    const tools=(await rpc('tools/list')).tools;
    const names=tools.map(t=>t.name);
    assert(tools.find(t=>t.name==='project_edit').inputSchema.properties.changes.items.properties.op.enum.includes('transform'));
    assert(names.includes('disband_separate'));
    const status = await tool('reidom_status');
    assert.equal(status.host, 'cli');
    assert.equal(resolve(status.workspace), root);
    await Promise.all([status.project_schema, status.editing_guide].map(json));
    const index = async () => (await json(status.library_index)).projects;
    const created = await tool('project_create', creation);
    assert.equal(created.created, !restart);
    const project_id = created.project_id;
    const item = async () => (await index()).find(p => p.id === project_id);
    if (restart) {
      assert.equal(project_id, edit.project_id);
      assert.equal((await item()).revision, 1);
      assert.equal((await index()).length, 2);
      return;
    }
    const other = spawnSync(exe,args,{env, windowsHide:true, encoding:'utf8', timeout:10000});
    assert.match(other.stderr,/Cannot lock MCP workspace/);
    assert((await tool('local_models',{action:'list'})).models.length > 0);
    if (fixtures) {
      for (const [model,file] of [['basic-pitch','basic-C4-E4-G4.wav'],['game-medium','voice-smoke-test.flac']]) {
        let job = await tool('local_models',{action:'transcribe',model,path:resolve(fixtures,file)});
        while (job.state === 'running') {
          await delay(250);
          job = await tool('local_models',{action:'status',job_id:job.id});
        }
        assert.equal(job.state,'complete', JSON.stringify(job.result));
        assert(job.result.note_count > 0);
        assert.equal((await readFile(job.result.midi_path)).toString('ascii',0,4),'MThd');
        console.log(model,job.result.note_count,'notes');
      }
    }
    const wave=Buffer.alloc(44+4410);
    assert(names.includes('audio_review'));
    const audio=await audioChecks(root,tool);
    for (const [at,value] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']]) wave.write(value,at);
    for (const [at,value] of [[4,wave.length-8],[16,16],[24,22050],[28,44100],[40,wave.length-44]])
      wave.writeUInt32LE(value,at);
    for (const [at,value] of [[20,1],[22,1],[32,2],[34,16]]) wave.writeUInt16LE(value,at);
    for(let i=44;i<wave.length;i+=2) wave.writeInt16LE(Math.round(Math.sin(i/16)*5000),i);
    await writeFile(join(root,'key.wav'),wave);
    const sfz=join(root,'test.sfz');
    await writeFile(sfz,'<region> key=64 sample=key.wav');
    const imported=await tool('import_sound_source',{path:sfz});
    assert.match(imported.id,/^local\.[a-f0-9]{64}$/);
    assert((await tool('list_sound_sources')).sources.some(s=>s.id===imported.id && s.preset===0));
    console.log('PASS: MCP imported and listed the SFZ preset');
    await tool('import_sound_source',{path:'relative.sf2'},true);
    await tool('project_import',{path:'relative.reidom'},true);
    edit = {project_id, expected_revision:0, edit_epoch:0, request_id:uid(), reason:'Standalone test', changes:[
      {op:'upsert',target:'tracks',items:[{id:'piano',name:'Piano',instrument:'piano'}]},
      {op:'upsert',target:'clips',items:[{id:'phrase',track_id:'piano',name:'Phrase',start_beats:0,duration_beats:4,
        notes:[{id:'note',pitch:64,start_beats:0,duration_beats:1,velocity:90},
               {id:'third',pitch:67,start_beats:0,duration_beats:1,velocity:90},
               {id:'carry',pitch:72,start_beats:3,duration_beats:1,velocity:90}]},
        {id:'next',track_id:'piano',name:'Answer',start_beats:3.5,duration_beats:2,
         notes:[{id:'repeat',pitch:72,start_beats:3.5,duration_beats:1,velocity:80}]}]},
    ]};
    edit.changes.push({op:'transform',target:'notes',clip_id:'phrase',ids:['note'],
      fields:{kind:'humanize',seed:5,timing_beats:0,velocity_range:20}});
    assert((await tool('project_edit',{...edit,mode:'validate'})).validated);
    assert.equal((await item()).revision, 0);
    await tool('project_edit',edit);
    await tool('project_edit',{...edit,request_id:uid()},true);
    assert.equal((await item()).revision, 1);
    const project=(await json((await item()).archive_path)).document.project;
    assert.equal(project.tracks.length,1);
    assert.notEqual(project.clips[0].notes[0].velocity,90);
    await tool('project_review',{project_id,expected_revision:0},true);
    const review=await tool('project_review',{project_id,expected_revision:1});
    assert.deepEqual(review.tracks[0].counts,{same_pitch_overlap:1});
    assert.equal(review.tracks[0].examples[0].related.note_id,'carry');
    assert.equal(review.tracks[0].examples[0].note.note_id,'repeat');
    assert.equal(review.tracks[0].max_polyphony,2);
    const request={project_id,expected_revision:1};
    await tool('project_review',{...request,profiles:{missing:'drums'}},true);
    await tool('project_review',{...request,profiles:{piano:'mystery'}},true);
    const wind=await tool('project_review',{...request,profiles:{piano:'wind'}});
    assert.equal(wind.tracks[0].counts.solo_polyphony,1);
    assert.equal((await tool('project_review',request)).tracks[0].profile,'pitched');
    assert.equal((await item()).revision,1);
    await tool('project_export',{project_id,expected_revision:0,format:'midi'},true);
    for (const format of ['midi','wav','reidom']) {
      const {path} = await tool('project_export',{project_id,expected_revision:1,format});
      assert((await stat(path)).size > 32);
      if (format === 'reidom') {
        assert.notEqual((await tool('project_import',{path})).id,project_id);
        const cmd=join(root,'transform.json'), out=join(root,'edited.reidom');
        await writeFile(cmd,JSON.stringify({type:'notes.transform',payload:{clip_id:'phrase',ids:['note'],
          fields:{kind:'groove',grid_beats:.5,strength:1,offsets:[.05,0]}}}));
        const cli=(...argv)=>{
          const run=spawnSync(exe,argv,{env,windowsHide:true,encoding:'utf8',timeout:20000});
          assert.equal(run.status,0,run.stderr);
          return run.stdout;
        };
        cli('apply',path,cmd,out);
        const checked=JSON.parse(cli('review-audio',audio.path,'--reference',audio.reference));
        assert.deepEqual(checked.comparison,audio.same.comparison);
        for(const field of ['integrated_lufs','rms_dbfs','true_peak_dbtp'])
          assert(Math.abs(checked.input[field]-audio.same.input[field])<1e-8);
        await scoreChecks(root,cli,await json(path));
        const start=file=>JSON.parse(cli('inspect',file)).song.clips[0].notes[0].start_beats;
        assert.deepEqual(JSON.parse(cli('review',path)).tracks,review.tracks);
        assert.deepEqual(JSON.parse(cli('review',path,'--profile','piano','wind')).tracks,wind.tracks);
        const solo=await json(path);
        solo.project.tracks[0].monophonic=true;
        solo.project.clips[1].start_beats=4;
        solo.project.clips[1].notes[0].start_beats=4;
        const soloFile=join(root,'solo.reidom');
        await writeFile(soloFile,JSON.stringify(solo));
        const report=JSON.parse(cli('review',soloFile)).tracks[0];
        assert.deepEqual(report.counts,{mono_simultaneous_onset:1});
        const line=solo.project.clips[1].notes;
        solo.project.tracks[0].monophonic=false;
        solo.project.time_signatures=[{start_beats:0,numerator:4,denominator:4},
          {start_beats:4,numerator:6,denominator:8}];
        solo.project.clips[1].start_beats=7;
        line[0].start_beats=7;
        line[0].performance={voice_id:'flute'};
        line.push({...line[0],note_id:'upper',pitch:74});
        const voices=join(root,'voices.reidom');
        await writeFile(voices,JSON.stringify(solo));
        const same=JSON.parse(cli('review',voices)).tracks[0];
        assert.deepEqual(same.counts,{voice_collision:1});
        assert.equal(same.examples[0].bar,3);
        assert.equal(same.examples[0].note.start_beats,7);
        line[1].performance={voice_id:'oboe'};
        const separate=join(root,'separate.reidom');
        await writeFile(separate,JSON.stringify(solo));
        assert.equal(JSON.parse(cli('review',separate)).tracks[0].finding_count,0);
        console.log('PASS: read-only CLI/MCP review, piano chord, solo, cross-clip overlap and exact boundary');
        assert.equal(start(path),0);
        assert.equal(start(out),.05);
        console.log("PASS: standalone CLI apply + inspect leaves source untouched");
      } else {
        const bytes = await readFile(path);
        assert.equal(bytes.toString('ascii',0,4),format==='midi'?'MThd':'RIFF');
        if (format==='wav') assert(bytes.subarray(256).some(b=>b>0));
      }
    }
  } finally {
    child.stdin.end();
    const [code] = await exit;
    clearTimeout(timer);
    assert.equal(code,0);
  }
}
try {
  if (fixtures) {
    for (const dir of ['basic-pitch-0.4.0','game-medium-1.0.3'])
      await cp(join(fixtures,dir),join(library,dir),{recursive:true});
  }
  await session(false);
  await session(true);
  console.log('Standalone MCP: create, validate, edit, conflict, models, sounds, export/import, lock, EOF and restart passed');
} finally {
  await rm(root, {recursive:true, force:true, maxRetries:3});
}
