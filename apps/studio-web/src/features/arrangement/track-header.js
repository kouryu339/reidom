import { trackSoundLabel } from "../audio/instrument-catalog.js";
import { t } from "../../shared/i18n.js";

export function createTrackHeader({ track, index, selected, active, manual, effects, select, openSound, openMenu, toggle }) {
  const header = document.createElement("header");
  header.className = "arrangement-track-head";
  const identity = document.createElement("button");
  identity.type = "button";
  identity.className = "track-identity";
  const name = track.name || track.track_id;
  const instrument = trackSoundLabel(track);
  identity.title = `${name} · ${instrument}`;
  identity.setAttribute("aria-label",`选择轨道：${name}`);
  const number = node("span","track-index",String(index + 1).padStart(2,"0"));
  const text = node("span","track-identity-text");
  text.append(node("strong","",name),node("small","",instrument));
  const levels = node("span","audio-meter track-head-meter");
  levels.dataset.trackMeter = track.track_id;
  levels.setAttribute("aria-hidden","true");
  levels.append(node("i",""));
  identity.append(number,text);
  const controls = node("div","track-head-controls");
  for (const [key,title] of [["mute",t("trackMute")],["solo",t("trackSolo")]]) {
    const button = node("button","track-mix-toggle",title);
    button.type = "button";
    button.dataset.control = key;
    button.hidden = !manual;
    button.title = title;
    button.setAttribute("aria-label",`${title}：${name}`);
    button.setAttribute("aria-pressed",String(Boolean(track[key])));
    button.onclick = () => void toggle(key);
    controls.append(button);
  }
  const sound = node("button","track-sound");
  sound.innerHTML = '<svg viewBox="0 0 18 18" width="16" height="16" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none" aria-hidden="true"><path d="M3 3v4m0 4v4m6-12v7m0 4v1m6-12v2m0 4v6"/><circle cx="3" cy="9" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="15" cy="7" r="2"/></svg>';
  sound.type = "button";
  sound.dataset.trackEffects = "";
  sound.setAttribute("aria-controls", "track-effects-panel");
  sound.setAttribute("aria-expanded", "false");
  sound.title = t("sound") + (effects ? " · FX " + effects : "");
  sound.setAttribute("aria-label",`${t("sound")}：${name}`);
  sound.onclick = openSound;
  const more = node("button","track-more");
  more.type = "button";
  more.hidden = !manual;
  more.dataset.control = "track-menu";
  more.setAttribute("aria-label",`轨道操作：${name}`);
  more.setAttribute("aria-haspopup","menu");
  more.title = [track.arm ? "录音已预备" : "", track.monitor ? "输入监听已开启" : ""].filter(Boolean).join(" · ") || "轨道操作";
  if (track.arm || track.monitor) more.dataset.attention = track.arm ? "record" : "monitor";
  more.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="3" cy="8" r="1"/><circle cx="8" cy="8" r="1"/><circle cx="13" cy="8" r="1"/></svg>';
  more.onclick = event => openMenu(event,more);
  identity.onclick = select;
  identity.addEventListener("keydown",event=>{
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      openMenu(event,identity);
    }
  });
  controls.append(sound,more);
  header.append(identity,controls,levels);
  updateTrackHeader(header,{active,selected});
  return header;
}

export function updateTrackHeader(header, { active, selected }) {
  const identity = header?.querySelector(".track-identity");
  if (!identity) return;
  identity.setAttribute("aria-pressed",String(Boolean(selected)));
  if (active) identity.setAttribute("aria-current","true");
  else identity.removeAttribute("aria-current");
}

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}
