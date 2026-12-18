import { builtinInstrumentId, findInstruments, instrumentFamilies, sourceChoiceId } from "./instrument-catalog.js";
import { createSamplePicker, sampleAccept } from "./sample-picker.js";
import { createSoundFontPicker } from "./soundfont-picker.js";
import { bindStudioDialog } from "../../shared/studio-dialog.js";
import { t } from "../../shared/i18n.js";

export async function requestTrackSound({ name, instrument, sampler, soundfont, audition, auditionSampler, apply, listSoundPacks }) {
  if (document.querySelector("dialog[open]")) return null;
  const creating = name !== undefined;
  let selected = creating ? "starter.piano" : sourceChoiceId(soundfont?.pack_id, soundfont?.preset) || builtinInstrumentId(instrument);
  let family = "", installedPacks = [];
  let previewing = false;
  const dialog = document.createElement("dialog");
  dialog.className = "settings-dialog studio-dialog sound-picker";
  dialog.setAttribute("aria-labelledby", "sound-picker-title");
  dialog.innerHTML = `<form>
    <header class="studio-dialog-header"><h2 id="sound-picker-title">${t(creating ? "addTrack" : "changeSound")}</h2></header>
    <div class="studio-dialog-body">
    <label>${t("soundSource")}<select name="sound-source"><option value="builtin">${t("instrumentLibrary")}</option><option value="sample">${t("wavSample")}</option><option value="soundfont">SoundFont</option></select></label>
    <fieldset data-builtin><legend>${t("chooseInstrument")}</legend>
      <input type="search" aria-label="${t("searchSound")}" placeholder="${t("searchSound")}">
      <div class="instrument-filters" role="group" aria-label="${t("instrumentFamily")}"></div>
      <div class="sound-picker-list"></div>
    </fieldset>
    <fieldset data-soundfont hidden><legend>SoundFont</legend>
      <div class="sample-file-row"><button type="button">选择 SF2</button><span data-font-name></span></div>
      <input type="file" accept=".sf2" hidden>
      <label>音色<select></select></label>
    </fieldset>
    <fieldset data-sampler hidden><legend>WAV / FLAC / AIFF</legend>
      <div class="sample-file-row"><button type="button" data-choose-sample></button><span data-sample-name></span></div>
      <input type="file" accept="${sampleAccept}" hidden>
      <label>原始音高<select aria-label="采样原始音高"></select></label>
    </fieldset>
    ${creating ? `<label>${t("trackName")}<input name="trackName" required maxlength="80"></label>` : ''}
    </div>
    <footer class="studio-dialog-footer"><p data-dialog-status role="status"></p><button type="button" data-preview>${t("previewSound")}</button><button type="button" data-dialog-close>${t("cancel")}</button>
    <button class="dialog-primary" type="submit">${t(creating ? "addTrack" : "applySound")}</button></footer>
  </form>`;
  const modal = bindStudioDialog(dialog);
  const form = dialog.querySelector("form");
  const nameInput = form.elements.namedItem("trackName");
  const search = form.querySelector("input[type=search]");
  const list = form.querySelector(".sound-picker-list");
  const filters = form.querySelector(".instrument-filters");
  const preview = form.querySelector("[data-preview]");
  const submit = form.querySelector("[type=submit]");
  const source = form.elements.namedItem("sound-source");
  const builtin = form.querySelector("[data-builtin]");
  const samplePanel = form.querySelector("[data-sampler]"), fontPanel=form.querySelector("[data-soundfont]");
  let matches = [];
  if (nameInput) nameInput.value = name;
  source.value = instrument==="soundfont" && soundfont && !soundfont.pack_id ? "soundfont" : instrument==="sampler" && sampler ? "sample" : "builtin";
  const update = () => {
    const busy = modal.pending;
    const isSample = source.value === "sample";
    const isFont = source.value === "soundfont";
    const available = isFont ? font.available : isSample ? sample.available : matches.some(({id}) => id === selected);
    builtin.hidden = isSample || isFont;
    fontPanel.hidden = !isFont;
    samplePanel.hidden = !isSample;
    source.disabled = busy;
    builtin.disabled = busy;
    if (nameInput) nameInput.disabled = busy;
    sample.mountState(busy);
    font.mountState(busy);
    submit.disabled = !available || busy;
    preview.disabled = !available || busy || previewing;
  };
  const report = text => modal.message(text, Boolean(text));
  const sample = createSamplePicker(samplePanel, { current:sampler, update, report, auditionCurrent:auditionSampler });
  const font=createSoundFontPicker(fontPanel,{current:soundfont?.pack_id ? null : soundfont,update,report});
  source.onchange = () => { sample.stop(); modal.message(); update(); };
  for (const [value, key] of [["","allInstruments"], ...Object.entries(instrumentFamilies)]) {
    const button = document.createElement("button");
    button.type = "button"; button.textContent = t(key);
    button.setAttribute("aria-pressed", String(value === family));
    button.onclick = () => {
      family = value;
      for (const other of filters.children) other.setAttribute("aria-pressed", String(other === button));
      renderOptions();
    };
    filters.append(button);
  }
  const renderOptions = () => {
    matches = findInstruments(search.value, family, installedPacks);
    const groups = [];
    for (const [group, key] of Object.entries(instrumentFamilies)) {
      const items = matches.filter(item => item.group === group);
      if (!items.length) continue;
      const block = document.createElement("section");
      const heading = document.createElement("h3");
      heading.textContent = t(key);
      block.append(heading, ...items.map(({id,label,pack}) => {
      const row = document.createElement("label");
      const radio = document.createElement("input");
      radio.type = "radio"; radio.name = "sound"; radio.value = id; radio.checked = selected === id;
      const text = document.createElement("span"); text.textContent = label;
      row.append(radio,text);
      if (pack) {
        const origin = document.createElement("small"); origin.textContent = pack.library || t("installedSoundPack");
        row.append(origin);
      }
      return row;
      }));
      groups.push(block);
    }
    if (!groups.length) {
      const empty = document.createElement("p"); empty.textContent = t("noSoundMatches");
      groups.push(empty);
    }
    list.replaceChildren(...groups);
    list.scrollTop = 0;
    const loadingMissing = soundfont?.pack_missing && selected === sourceChoiceId(soundfont.pack_id, soundfont.preset) && !matches.some(item => item.id === selected);
    modal.message(loadingMissing ? t("packMissingPicker") : "");
    update();
  };
  search.oninput = renderOptions;
  search.onkeydown = event => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    const radio = list.querySelector("input:checked") || list.querySelector("input");
    if (radio) { radio.click(); radio.focus(); }
  };
  list.onchange = (event) => { selected = event.target.value; modal.message(); update(); };
  nameInput?.addEventListener("input", () => modal.message());
  preview.onclick = async () => {
    previewing = true; update();
    try {
      if (source.value === "sample") await sample.audition();
      else if (source.value==="soundfont") await audition("soundfont",font.payload());
      else {
        const pack = matches.find(item => item.id === selected)?.pack;
        if (pack) await audition("soundfont", { pack_id: pack.id, preset: pack.preset });
        else await audition(selected);
      }
    }
    catch (error) { if (dialog.open && !modal.pending) report(`${t("previewSoundFailed")}：${error.message || error}`); }
    finally { previewing = false; update(); }
  };
  renderOptions();
  sample.render();
  font.render();
  return new Promise(resolve => {
    let result = null;
    dialog.addEventListener("close", () => {
      sample.stop();
      dialog.remove();
      resolve(result);
    }, {once:true});
    form.onsubmit = async event => {
      event.preventDefault();
      if (modal.pending || submit.disabled) return;
      const trackName = nameInput?.value.trim();
      if (creating && !trackName) { report(t("missingTrackName")); nameInput.focus(); return; }
      modal.setPending(true); modal.message(t(creating ? "addingTrack" : "applyingSound")); update();
      try {
        sample.stop();
        const pack = matches.find(item => item.id === selected)?.pack;
        const draft = source.value === "sample"
          ? { name:trackName, instrument:"sampler", sampler:await sample.payload() }
          : source.value==="soundfont" ? {name:trackName,instrument:"soundfont",soundfont:font.payload()}
            : pack ? {name:trackName,instrument:"soundfont",soundfont:{pack_id:pack.id,preset:pack.preset}}
              : { name:trackName, instrument:selected };
        await apply(draft);
        result = draft; dialog.close();
      } catch (error) { report(error.message || String(error)); }
      finally { modal.setPending(false); update(); if (dialog.open) submit.focus({preventScroll:true}); }
    };
    if (!modal.show({focus:source.value === "builtin" ? search : source})) { resolve(null); return; }
    if (listSoundPacks) void listSoundPacks().then(packs => {
      if (dialog.open && Array.isArray(packs)) { installedPacks = packs; renderOptions(); }
    }).catch(error => console.warn("Cannot load installed sound packs", error));
  });
}
