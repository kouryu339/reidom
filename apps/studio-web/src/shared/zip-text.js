import { zipCrc32 } from "./zip-store.js";

const invalidZip = () => new Error("DAWproject 的 ZIP 结构无效或不受支持");

async function inflate(bytes, length) {
  const result = new Uint8Array(length);
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  let offset = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.length > length) throw invalidZip();
      result.set(value,offset);
      offset += value.length;
    }
    if (offset !== length) throw invalidZip();
    return result;
  } finally { await reader.cancel().catch(()=>{}); }
}

// Read only selected member names; never create files or follow paths from the ZIP.
export async function readZipText(buffer, wanted, maxTextBytes = 8 * 1024 * 1024) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u16 = at => view.getUint16(at,true), u32 = at => view.getUint32(at,true);
  let end = bytes.length - 22;
  const min = Math.max(0,end-65535);
  while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end+20) !== bytes.length)) --end;
  if (end < min || u16(end+4) || u16(end+6) || u16(end+8) !== u16(end+10)) throw invalidZip();
  const directory = u32(end+16), directorySize = u32(end+12), count = u16(end+10);
  if (count > 4096 || directory + directorySize !== end) throw invalidZip();
  const utf8 = new TextDecoder("utf-8",{fatal:true});
  const result = new Map();
  let at = directory, total = 0;
  for (let i=0;i<count;++i) {
    if (at+46>end || u32(at)!==0x02014b50) throw invalidZip();
    const nameLength = u16(at+28), next = at+46+nameLength+u16(at+30)+u16(at+32);
    if (next>end) throw invalidZip();
    const memberName = String.fromCharCode(...bytes.subarray(at+46,at+46+nameLength));
    if (wanted.includes(memberName)) {
      const flags = u16(at+8), method = u16(at+10), compressed = u32(at+20), length = u32(at+24);
      const local = u32(at+42), crc = u32(at+16);
      if (result.has(memberName) || (flags & ~0x80e) || (method!==0 && method!==8) ||
          u16(at+34) || local+30>directory || u32(local)!==0x04034b50 ||
          u16(local+6)!==flags || u16(local+8)!==method || u16(local+26)!==nameLength) throw invalidZip();
      const data = local+30+nameLength+u16(local+28);
      if (data+compressed>directory || (method===0 && compressed!==length) ||
          String.fromCharCode(...bytes.subarray(local+30,local+30+nameLength))!==memberName) throw invalidZip();
      total += length;
      if (total>maxTextBytes) throw new Error("DAWproject 的编排数据过大");
      const stored = bytes.subarray(data,data+compressed);
      const decoded = method===0 ? stored : await inflate(stored,length);
      if (zipCrc32(decoded)!==crc) throw new Error("DAWproject 归档校验失败");
      result.set(memberName,utf8.decode(decoded));
    }
    at=next;
  }
  if (at!==end) throw invalidZip();
  return result;
}
