// Plain text is the canonical transfer format, including across WebView windows.
const header = "Reidom MIDI v1 | offset(beats) duration(beats) pitch velocity channel";
export function phraseText(notes) {
  return [header,...notes.map(n=>[n.offset_beats,n.duration_beats,n.pitch,n.velocity,n.channel ?? 1,
    ...(n.performance ? [JSON.stringify(n.performance)] : [])].join("\t"))].join("\n");
}
export function readPhrase(text) {
  if (!text?.startsWith(header)) return null;
  const invalid = () => { throw new Error("音符剪贴板格式或范围无效"); };
  if (text.length > 512000) invalid();
  const [title,...lines] = text.trimEnd().split(/\r?\n/);
  if(title!==header || !lines.length || lines.length>4096) invalid();
  return lines.map(line=>{
    const fields=line.trim().split(/\s+/);
    let performance;
    if (fields.length === 6) {
      try { performance = JSON.parse(fields.pop()); } catch { invalid(); }
      if (!performance || Array.isArray(performance) || typeof performance !== "object") invalid();
    }
    const [offset_beats,duration_beats,pitch,velocity,channel]=fields.map(Number);
    if(fields.length!==5 || ![offset_beats,duration_beats,pitch,velocity,channel].every(Number.isFinite)
      || offset_beats<0 || duration_beats<=0 || !Number.isInteger(pitch) || pitch<0 || pitch>127
      || !Number.isInteger(velocity) || velocity<1 || velocity>127 || !Number.isInteger(channel) || channel<1 || channel>16) invalid();
    return {offset_beats,duration_beats,pitch,velocity,channel,...(performance ? {performance} : {})};
  });
}
