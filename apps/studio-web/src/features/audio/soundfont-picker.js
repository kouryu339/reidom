export const maxSoundFontBytes = 6 * 1024 * 1024;

export function soundFontPresets(bytes) {
  const data = new DataView(bytes);
  const fail = () => { throw new Error("无法读取 SF2 音色库"); };
  const tag = at => String.fromCharCode(...new Uint8Array(bytes,at,4));
  if (data.byteLength<12 || tag(0)!=="RIFF" || tag(8)!=="sfbk" ||
      data.getUint32(4,true)!==data.byteLength-8) fail();
  function chunks(start,end,id,list) {
    let found;
    for (let at=start;at<end;) {
      if (end-at<8) fail();
      const len=data.getUint32(at+4,true), from=at+8;
      at=from+len+(len%2);
      if (at>end) fail();
      if (tag(from-8)!==id || (list && (len<4 || tag(from)!==list))) continue;
      if (found) fail();
      found=[from+(list?4:0),from+len];
    }
    return found;
  }
  const hydra=chunks(12,data.byteLength,"LIST","pdta");
  const headers=hydra && chunks(...hydra,"phdr");
  if (!headers) fail();
  const [start,end]=headers, count=(end-start)/38-1;
  if (!Number.isInteger(count) || count<1 || count>1024) fail();
  const decoder=new TextDecoder(), presets=[], ids=new Set();
  for (let i=0;i<count;++i) {
    const at=start+i*38, program=data.getUint16(at+20,true), bank=data.getUint16(at+22,true);
    const id=bank*128+program;
    if (program>127 || bank>128 || ids.has(id)) fail();
    ids.add(id);
    const name=decoder.decode(new Uint8Array(bytes,at,20)).split("\0",1)[0].trim() || String(program+1);
    presets.push({id,name});
  }
  return presets.sort((a,b)=>a.id-b.id);
}

export function createSoundFontPicker(panel, {current, update, report}) {
  const input=panel.querySelector('input[type="file"]'), button=panel.querySelector("button"),
    caption=panel.querySelector("[data-font-name]"), select=panel.querySelector("select");
  let active=null, loading=false;
  function render() {
    const presets=active?.presets || current?.presets || [];
    caption.textContent=active?.name || current?.name || "未选择文件";
    caption.title=caption.textContent;
    select.replaceChildren(...presets.map(({id,name})=>new Option(
      id>=16384 ? `鼓组 · ${name}` : name,String(id))));
    if (!active && current) select.value=String(current.preset);
    update();
  }
  button.onclick=()=>input.click();
  input.onchange=async()=>{
    const [file]=input.files;
    input.value="";
    if (!file) return;
    if (!/\.sf2$/i.test(file.name) || !file.size || file.size>maxSoundFontBytes) {
      report("请选择不超过 6 MiB 的 SF2 文件");
      return;
    }
    loading=true; update(); report("");
    try {
      const bytes=await file.arrayBuffer();
      const presets=soundFontPresets(bytes);
      let raw="";
      for (let i=0;i<bytes.byteLength;i+=8192)
        raw+=String.fromCharCode(...new Uint8Array(bytes,i,Math.min(8192,bytes.byteLength-i)));
      active={name:file.name,presets,encoded:btoa(raw)};
    } catch (error) { report(error.message); }
    finally { loading=false; render(); }
  };
  return {
    render,
    get available() { return !loading && select.selectedIndex>=0 && Boolean(active || current); },
    mountState(busy) { button.disabled=busy || loading; select.disabled=busy || loading || !select.length; },
    payload() { return {preset:Number(select.value),...(active ? {name:active.name,sf2_base64:active.encoded} : {})}; },
  };
}
