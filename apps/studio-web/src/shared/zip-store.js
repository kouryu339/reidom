// ZIP 1.0 stored entries. This writer emits two small UTF-8 files; no ZIP64 or compression.
const crcTable = Uint32Array.from({length:256}, (_, value) => {
  for (let bit=0; bit<8; ++bit) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value;
});

export function zipCrc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

export function storedZip(entries) {
  const encoder = new TextEncoder();
  const files = entries.map(([name, content]) => ({name:encoder.encode(name), data:encoder.encode(content)}));
  const localSize = files.reduce((size,file)=>size + 30 + file.name.length + file.data.length,0);
  const directorySize = files.reduce((size,file)=>size + 46 + file.name.length,0);
  const buffer = new Uint8Array(localSize + directorySize + 22);
  const view = new DataView(buffer.buffer);
  const u16 = (offset, value) => view.setUint16(offset,value,true);
  const u32 = (offset, value) => view.setUint32(offset,value,true);
  let local = 0, directory = localSize;
  for (const {name,data} of files) {
    const crc = zipCrc32(data);
    u32(local,0x04034b50);
    u16(local+4,20); u16(local+6,0x800); u16(local+12,33);
    u32(local+14,crc); u32(local+18,data.length); u32(local+22,data.length); u16(local+26,name.length);
    buffer.set(name,local+30);
    buffer.set(data,local+30+name.length);
    u32(directory,0x02014b50);
    u16(directory+4,20); u16(directory+6,20); u16(directory+8,0x800); u16(directory+14,33);
    u32(directory+16,crc); u32(directory+20,data.length); u32(directory+24,data.length);
    u16(directory+28,name.length); u32(directory+42,local);
    buffer.set(name,directory+46);
    local += 30 + name.length + data.length;
    directory += 46 + name.length;
  }
  u32(directory,0x06054b50);
  u16(directory+8,files.length); u16(directory+10,files.length);
  u32(directory+12,directorySize); u32(directory+16,localSize);
  return buffer;
}
