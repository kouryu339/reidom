// Offline compatibility map, not a general SFZ preprocessor. Never execute directives.
import {readFile,writeFile,lstat} from "node:fs/promises";
import {join,resolve} from "node:path";

if(!process.argv[2]) throw Error("Usage: node scripts/prepare-smdrums.mjs SMDrums-HEAD");
const root=resolve(process.argv[2]);
async function read(...parts) {
  let file=root;
  for(const part of parts) {
    file=join(file,part);
    if((await lstat(file)).isSymbolicLink()) throw Error("Linked mapping: "+file);
  }
  if((await lstat(file)).size>1024*1024) throw Error("Oversized mapping: "+file);
  return (await readFile(file,"utf8")).replaceAll("\r","");
}
const kit=await read("Programs","SM_Drums_kit.sfz");
const keys=new Map(Array.from(kit.matchAll(/^#define\s+(\$\w+KEY)\s+(\d+)\s*$/gm),m=>[m[1],Number(m[2])]));
if(!/^#define\s+\$HHGRP\s+3\s*$/m.test(kit)) throw Error("Unexpected SMDrums hat group");
const output=["// SMDrums: cyclic alternates, no CC mixer.","<global> loop_mode=one_shot"];
let count=0;
for(const [,file] of kit.matchAll(/^#include "mappings\/(smdrums_sfz_\w+\.sfz)"/gm)) {
  const groups=(await read("Programs","mappings",file)).split("<group>").slice(1);
  if(!groups.length) throw Error("No groups: "+file);
  for(const [i,group] of groups.entries()) {
    const [header,...zones]=group.split("<region>");
    const key=keys.get(header.match(/^key=(\$\w+)/m)?.[1]);
    if(!Number.isInteger(key)||key>127||!zones.length) throw Error("Invalid group: "+file);
    const hat=/^group=3\s*$/m.test(header);
    if(hat!==/^off_by=\$HHGRP\s*$/m.test(header)) throw Error("Unexpected choke mapping: "+file);
    output.push(`<group> key=${key} seq_length=${groups.length} seq_position=${i+1}`+
      (hat?" group=3 off_by=3":""));
    for(const zone of zones) {
      const path=zone.match(/^sample=(.+)$/m)?.[1].trim().replaceAll("\\","/");
      if(!path?.startsWith("../Samples/") || /[=:<>]|\.\./.test(path.slice(3)) || !/\.wav$/i.test(path))
        throw Error("Unexpected sample: "+path);
      const lo=zone.match(/^lovel=(\d+)/m)?.[1]??1;
      const hi=zone.match(/^hivel=(\d+)/m)?.[1]??127;
      output.push(`<region> lovel=${lo} hivel=${hi} sample=${path.slice(3)}`);
      ++count;
    }
  }
}
if(count!==3358) throw Error("Unexpected SMDrums revision: "+count+" regions");
const dest=join(root,"Reidom-SMDrums-OneShot.sfz");
await writeFile(dest,output.join("\n"),{flag:"wx"});
console.log(dest,count,"regions; cyclic alternates, one-shot playback and hi-hat muting; no CC mixer.");
