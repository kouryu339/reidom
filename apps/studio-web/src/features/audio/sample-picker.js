import { t } from "../../shared/i18n.js";

export const maxSampleBytes = 512 * 1024;
export const sampleAccept = ".wav,.flac,.aiff,.aif";

export function validateSampleFile(file) {
  if (!/\.(wav|flac|aiff?)$/i.test(file?.name || "")) throw new Error(t("sampleFormats"));
  if (!Number.isFinite(file.size) || file.size <= 0 || file.size > maxSampleBytes)
    throw new Error(t("sampleSize"));
}

export async function readSampleFile(file, rootPitch) {
  validateSampleFile(file);
  if (!Number.isInteger(rootPitch) || rootPitch < 0 || rootPitch > 127) throw new Error("请选择有效的原始音高");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const identifier = offset => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  const valid = /\.wav$/i.test(file.name) ? identifier(0)==="RIFF" && identifier(8)==="WAVE"
    : /\.flac$/i.test(file.name) ? identifier(0)==="fLaC"
    : identifier(0)==="FORM" && ["AIFF","AIFC"].includes(identifier(8));
  if (bytes.length !== file.size || !valid) throw new Error(t("sampleFormats"));
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return { name:file.name, root_pitch:rootPitch, wav_base64:btoa(binary) };
}

export function sampleRootLabel(pitch) {
  const names = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
  return `${names[pitch % 12]}${Math.floor(pitch / 12) - 1}`;
}

export function createSamplePicker(panel, { current, fixedPitch, update, report, auditionCurrent }) {
  const input = panel.querySelector("input[type=file]");
  const choose = panel.querySelector("[data-choose-sample]");
  const caption = panel.querySelector("[data-sample-name]");
  const root = panel.querySelector("select");
  root?.append(...Array.from({length:128}, (_, pitch) => new Option(sampleRootLabel(pitch), String(pitch))));
  if (root) root.value = String(current?.root_pitch ?? 60);
  let file = null, preview = null, previewUrl = null;
  function stop() {
    preview?.pause();
    preview = null;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
  }
  function render() {
    caption.textContent = file?.name || current?.name || "未选择文件";
    caption.title = caption.textContent;
    choose.textContent = t(file || current ? "replaceSample" : "chooseSample");
    update();
  }
  choose.onclick = () => input.click();
  input.onchange = () => {
    const [selected] = input.files;
    input.value = "";
    if (!selected) return;
    try {
      validateSampleFile(selected);
      stop();
      file = selected;
      report("");
      render();
    } catch (error) { report(error.message); }
  };
  return {
    render, stop,
    get available() { return Boolean(file || current); },
    mountState(busy) { choose.disabled = busy; if (root) root.disabled = busy; },
    payload() {
      const pitch = fixedPitch ?? Number(root.value);
      return file ? readSampleFile(file, pitch) : { root_pitch:pitch };
    },
    async audition() {
      stop();
      if (!file) return auditionCurrent?.(fixedPitch ?? current?.root_pitch ?? 60);
      previewUrl = URL.createObjectURL(file);
      const player = new Audio(previewUrl);
      preview = player;
      player.volume = 0.65;
      player.addEventListener("ended", () => { if (preview === player) stop(); }, { once:true });
      try { await player.play(); }
      catch (error) { if (preview === player) stop(); throw error; }
    },
  };
}
