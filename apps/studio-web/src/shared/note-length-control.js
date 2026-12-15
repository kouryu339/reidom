import { isDragLength, parseBeatLength } from "./note-time.js";
import { locale, t } from "./i18n.js";

const lengths=[
  ["grid","跟随网格","Follow grid"],["0.125","1/32 音符","1/32 note"],["0.25","1/16 音符","1/16 note"],
  ["0.5","1/8 音符","1/8 note"],["1","1/4 音符","1/4 note"],["2","1/2 音符","1/2 note"],["4","全音符","Whole note"],
];

export function bindNoteLength(select,input,{read,write,grid}) {
  let custom="0.18";
  function render() {
    const value=read() || "grid";
    const preset=lengths.some(([id])=>id===value);
    select.replaceChildren(...lengths.map(([id,zh,en])=>new Option(locale()==="en"?en:zh,id)),
      new Option(t("dragNoteLength"),"drag"), new Option(t("customNoteLength"),"custom"));
    select.value=preset ? value : isDragLength(value) ? "drag" : "custom";
    const exact=select.value==="custom";
    if (exact) custom=value;
    input.hidden=!exact;input.disabled=!exact;
    input.value=custom;input.setCustomValidity("");
    input.setAttribute("aria-label",t("customLengthBeats"));
    input.title=t("customLengthExample");
  }
  select.addEventListener("change",()=>{
    const isCustom=select.value==="custom";
    write(isCustom ? custom : select.value==="drag" ? "drag:"+grid() : select.value);render();
    if (isCustom) {input.focus();input.select();}
  });
  function apply() {
    const value=input.value.trim();
    if (parseBeatLength(value)===null) {
      input.setCustomValidity(t("invalidLengthBeats"));input.reportValidity();
      return false;
    }
    custom=value;
    write(value);return true;
  }
  input.addEventListener("input",()=>input.setCustomValidity(""));
  input.addEventListener("change",()=>{if (!apply()) {input.value=custom;input.setCustomValidity("");}});
  input.addEventListener("keydown",event=>{
    if (event.key==="Enter") {event.preventDefault(); if (apply()) select.focus();}
    if (event.key==="Escape") {event.preventDefault();event.stopPropagation();input.value=custom;input.setCustomValidity("");select.focus();}
  });
  return render;
}
