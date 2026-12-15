import { locale, t } from "../../shared/i18n.js";
import orchestra from "../../../../../contracts/orchestra-instruments.json" with { type: "json" };
import band from "../../../../../contracts/band-instruments.json" with { type: "json" };

export const instrumentFamilies = Object.freeze({
  piano: "familyPiano",
  guitar: "familyGuitar",
  bass: "familyBass",
  strings: "familyStrings",
  brass: "familyBrass",
  woodwinds: "familyWoodwinds",
  drums: "familyDrums",
  synth: "familySynth",
  custom: "familyCustom",
});

const entries = [
  ["starter.piano", "piano", "立式钢琴", "Upright piano", []],
  ["piano", "piano", "钢琴音色", "Synth piano", ["midi"]],
  ["starter.guitar", "guitar", "尼龙吉他", "Nylon guitar", []],
  ["guitar", "guitar", "吉他音色", "Synth guitar", ["electric-guitar"]],
  ["starter.bass", "bass", "指弹贝斯", "Fingerstyle bass", []],
  ["bass", "bass", "贝斯音色", "Synth bass", ["electric-bass"]],
  ["starter.drums", "drums", "原声鼓组", "Acoustic kit", []],
  ["drums", "drums", "电子鼓组", "Electronic kit", ["drum-kit"]],
  ["lead", "synth", "主音合成器", "Synth lead", ["synth-lead", "soft-synth-lead"]],
  ["pad", "synth", "氛围合成器", "Synth pad", ["warm-pad"]],
  ...[...orchestra, ...band].map(({id, family, zh, en}) => [id, family, zh, en, []]),
];

export function builtinInstrumentId(value = "") {
  const id = String(value).trim().toLowerCase();
  return entries.find(([key, , , , aliases]) => key === id || aliases.includes(id))?.[0] || null;
}

export function trackInstrumentId(track) {
  return track?.instrument_ref || track?.instrument || "";
}

export function isDrumTrack(track) {
  if (track?.vst3_instrument && !track.vst3_instrument.bypass) return false;
  const instrument = builtinInstrumentId(trackInstrumentId(track));
  return instrument === "drums" || instrument === "starter.drums" || instrument === "starter.snare";
}

export function trackSoundLabel(track) {
  if (track?.vst3_instrument && !track.vst3_instrument.bypass) return track.vst3_instrument.name;
  if (track?.soundfont?.pack_missing)
    return `${track.soundfont.preset_name} · ${t("packMissingShort")}`;
  return track?.soundfont?.preset_name || instrumentLabel(trackInstrumentId(track));
}

export function instrumentLabel(value) {
  if (value === "sampler") return t("wavSample");
  if (value === "soundfont") return "SoundFont";
  const entry = entries.find(([id]) => id === builtinInstrumentId(value));
  return (entry && entry[locale() === "en" ? 3 : 2]) ||
    (value ? `旧音源：${value}` : "未指定音源");
}

export function sourceChoiceId(id, preset) {
  return id?.startsWith("local.") ? `${id}:${preset}` : id;
}

export function findInstruments(query = "", family = "", packs = []) {
  const words = query.trim().toLowerCase().split(/\s+/);
  const builtins = entries.map(([id, group, zh, en, aliases]) => ({
    id, group, label: locale() === "en" ? en : zh,
    search: [id, group, t(instrumentFamilies[group]), zh, en, ...aliases].join(" "),
  }));
  const installed = packs.filter(pack => pack.installed).map(pack => {
    const group = Object.hasOwn(instrumentFamilies, pack.family) ? pack.family : "custom";
    return {id: sourceChoiceId(pack.id, pack.preset), group, label:pack.label, pack,
      search:[pack.id, pack.label, pack.library, pack.family, t(instrumentFamilies[group])].join(" ")};
  });
  return [...builtins, ...installed].filter(item =>
    (!family || item.group === family) && words.every(word => item.search.toLowerCase().includes(word)));
}
