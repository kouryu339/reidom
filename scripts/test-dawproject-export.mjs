import assert from "node:assert/strict";
import { crc32, deflateRawSync } from "node:zlib";
import { createDawproject } from "../apps/studio-web/src/features/project/dawproject-export.js";
import { readZipText } from "../apps/studio-web/src/shared/zip-text.js";

const project = {
  name: "和弦 & 草稿", tempo_map: [{ start_beats:0, bpm:96 }, {start_beats:7.5,bpm:110}],
  time_signatures: [{ start_beats:0, numerator:6, denominator:8 }, {start_beats:12,numerator:4,denominator:4}],
  tracks: [
    { track_id:"a", name:'钢琴 "正对照"', volume:.8, gain_points:[{beat:4,gain:.5}], sampler:{wav_base64:"PRIVATE_SAMPLE_BYTES"} },
    { track_id:"b", name:"晚入", mute:true },
  ],
  clips: [
    { track_id:"a", name:"开头 & 尾音", start_beats:4, duration_beats:2, notes:[
      { start_beats:3.5,duration_beats:1,pitch:60,channel:1,velocity:127 },
      { start_beats:5.5,duration_beats:1,pitch:65,channel:16,velocity:64 },
      { start_beats:6,duration_beats:1,pitch:67,channel:1,velocity:64 },
    ] },
    { track_id:"b", name:"间奏", start_beats:12, duration_beats:4, notes:[] },
  ],
  sections:[{name:"主歌",start_beats:4,duration_beats:8}],
};
const original = structuredClone(project);
const { fileName, bytes } = createDawproject(project);
function compressedFixture() {
  const name = Buffer.from("project.xml");
  const payload = Buffer.from("<Project version=\"1.0\"/>");
  const compressed = deflateRawSync(payload);
  const output = Buffer.alloc(30+name.length+compressed.length+46+name.length+22);
  const directory = 30+name.length+compressed.length;
  const end = directory+46+name.length;
  output.writeUInt32LE(0x04034b50,0);
  output.writeUInt16LE(8,8);
  output.writeUInt16LE(name.length,26);
  name.copy(output,30); compressed.copy(output,30+name.length);
  output.writeUInt32LE(0x02014b50,directory);
  output.writeUInt16LE(8,directory+10);
  output.writeUInt32LE(crc32(payload),directory+16);
  output.writeUInt32LE(compressed.length,directory+20);
  output.writeUInt32LE(payload.length,directory+24);
  output.writeUInt16LE(name.length,directory+28);
  name.copy(output,directory+46);
  output.writeUInt32LE(0x06054b50,end);
  output.writeUInt16LE(1,end+8); output.writeUInt16LE(1,end+10);
  output.writeUInt32LE(end-directory,end+12); output.writeUInt32LE(directory,end+16);
  return output;
}
if (process.argv.includes("--print-fixture")) {
  console.log(Buffer.from(bytes).toString("base64"));
} else {
  assert.deepEqual(project,original);
  assert.equal(fileName,"和弦 & 草稿.dawproject");
  const archive = Buffer.from(bytes), end = archive.length - 22;
  assert.equal(archive.readUInt32LE(end),0x06054b50);
  assert.equal(archive.readUInt16LE(end+10),2);
  let at = archive.readUInt32LE(end+16);
  const files = new Map();
  for (let i=0;i<2;++i) {
    assert.equal(archive.readUInt32LE(at),0x02014b50);
    const offset = archive.readUInt32LE(at+42);
    assert.equal(archive.readUInt32LE(offset),0x04034b50);
    const nameLength = archive.readUInt16LE(at+28);
    const name = archive.toString("utf-8",at+46,at+46+nameLength);
    assert.equal(archive.toString("utf-8",offset+30,offset+30+nameLength),name);
    const start = offset+30+nameLength+archive.readUInt16LE(offset+28);
    const file = archive.subarray(start,start+archive.readUInt32LE(at+24));
    assert.equal(crc32(file),archive.readUInt32LE(at+16));
    assert.equal(crc32(file),archive.readUInt32LE(offset+14));
    files.set(name,file.toString("utf-8"));
    at += 46+nameLength;
  }
  assert.equal(at,end);
  const data = files.get("project.xml"), meta = files.get("metadata.xml");
  for (const value of ['<Tempo id="tempo" unit="bpm" value="96"/>','<TimeSignature id="meter" numerator="6" denominator="8"/>',
    '<RealPoint time="7.5" value="110" interpolation="hold"/>','<TimeSignaturePoint time="12" numerator="4" denominator="4"/>',
    'name="钢琴 &quot;正对照&quot;"','name="开头 &amp; 尾音" time="4" duration="2"',
    'name="间奏" time="12" duration="4"','time="0" duration="0.5" channel="0" key="60" vel="1"',
    'time="1.5" duration="0.5" channel="15" key="65"','<RealPoint time="4" value="0.4"',
    '<Marker time="4" name="主歌"/>']) assert.ok(data.includes(value),value);
  assert.doesNotMatch(data,/key="67"|PRIVATE_SAMPLE_BYTES/);
  assert.ok(meta.includes("<Title>和弦 &amp; 草稿</Title>"));
  assert.match(meta,/samples, effects/);
  assert.throws(()=>createDawproject({tracks:[],clips:[]}),/添加轨道/);
  assert.equal((await readZipText(archive,["project.xml","metadata.xml"])).get("project.xml"),data);
  assert.equal((await readZipText(compressedFixture(),["project.xml"])).get("project.xml"),'<Project version="1.0"/>');
  const corrupted = Buffer.from(archive);
  corrupted[41] ^= 1;
  await assert.rejects(readZipText(corrupted,["project.xml"]),/校验/);
  await assert.rejects(readZipText(archive,["project.xml"],12),/过大/);
  await assert.rejects(readZipText(Buffer.from("truncated"),["project.xml"]),/ZIP/);
  console.log("PASS: DAWproject stored/deflated ZIP, read limits and CRC, clip timing, tempo, automation and metadata");
}
