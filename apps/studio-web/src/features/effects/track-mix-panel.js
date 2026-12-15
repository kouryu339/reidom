import { instrumentLabel, trackInstrumentId } from "../audio/instrument-catalog.js";
import { formatGain, formatPan } from "../audio/mix-values.js";
import { effectPresetPatch, effects } from "./effect-catalog.js";
import { createTrackMixSession } from "./track-mix-session.js";
import { openTrackGainAutomation } from "./track-gain-automation.js";
import { createTrackVst3 } from "./track-vst3.js";

export function createTrackMixPanel({
  root, getTarget, execute, canEdit, chooseSound, openMaster, canReturnToNotes, returnToNotes, onClose,
  getAutomationBeat = () => 0, getProjectEndBeat = () => 4,
  chooseVst3, applyVst3,
}) {
  const session = createTrackMixSession({ getTarget, canEdit, execute });
  const drafts = new WeakSet();
  const pending = new WeakMap();
  let view = null;
  async function commit(control, type, makePayload) {
    if (!root.contains(control)) return;
    drafts.delete(control);
    pending.set(control, (pending.get(control) || 0) + 1);
    try {
      await session.submit(type, makePayload);
    } finally {
      pending.set(control, pending.get(control) - 1);
      render();
    }
  }

  function bindRange(container, label, min, max, step, format, type, makePayload) {
    const field = element("label", "mix-range");
    const caption = element("span", "mix-range-caption");
    const output = element("output");
    const input = element("input");
    input.type = "range";
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.setAttribute("aria-label", label);
    caption.append(element("span", "", label), output);
    field.append(caption, input);
    container.append(field);
    input.addEventListener("input", () => {
      drafts.add(input);
      output.textContent = format(Number(input.value));
    });
    input.addEventListener("change", () => {
      const value = Number(input.value);
      void commit(input, type, track => makePayload(value, track));
    });
    input.addEventListener("pointercancel", () => {
      drafts.delete(input);
      render();
    });
    return {
      sync(value) {
        if (!drafts.has(input) && !pending.get(input)) input.value = String(value);
        output.textContent = format(Number(input.value));
      },
    };
  }

  function createSwitch(text, action) {
    const button = makeButton(text, action, "mix-switch");
    button.setAttribute("aria-pressed", "false");
    return button;
  }

  function createEffect(definition) {
    const { id, name, parameters, presets } = definition;
    const row = element("section", "mix-effect");
    const disclosure = element("details", "mix-effect-details");
    const summary = element("summary", "", name);
    const details = element("div", "mix-effect-settings");
    const presetLabel = element("label", "mix-preset");
    const preset = element("select");
    preset.setAttribute("aria-label", name + "预设");
    preset.title = "选择预设会启用此效果";
    preset.append(new Option("选用预设", ""), ...presets.map(item => new Option(item.name, item.id)),
      new Option("默认参数", "default"));
    presetLabel.append(element("span", "", "预设"), preset);
    details.append(presetLabel);
    preset.addEventListener("change", () => {
      const patch = effectPresetPatch(id, preset.value);
      preset.value = "";
      if (patch) void commit(preset, "effects.set_state", () => patch);
    });
    const ranges = parameters.map(parameter => bindRange(
      details, parameter.label, parameter.min, parameter.max, parameter.step,
      value => formatParameter(value, parameter.unit), "effects.set_state",
      value => ({ effect:id, parameters:{ [parameter.key]:value } }),
    ));
    disclosure.append(summary, details);
    const power = createSwitch("旁路", () => void commit(power, "effects.set_state", track => ({
      effect:id, enabled:!track.effects?.[id]?.enabled,
    })));
    power.setAttribute("aria-label", name + "启用");
    row.append(disclosure, power);
    return { row, sync(track) {
      const settings = track.effects?.[id] || {};
      power.textContent = settings.enabled ? "已启用" : "旁路";
      power.setAttribute("aria-pressed", String(Boolean(settings.enabled)));
      ranges.forEach((range, index) => {
        const parameter = parameters[index];
        range.sync(settings[parameter.key] ?? parameter.fallback);
      });
    }};
  }

  function mount(target) {
    const header = element("header", "mix-panel-header");
    const title = element("h2", "mix-panel-title");
    const subtitle = element("span", "mix-panel-context", "轨道声音");
    const meter = element("div", "audio-meter mix-track-meter");
    meter.dataset.trackMeter = target.track.track_id;
    meter.setAttribute("role", "meter");
    meter.setAttribute("aria-label", "轨道效果后电平");
    meter.setAttribute("aria-valuemin", "0");
    meter.setAttribute("aria-valuemax", "100");
    meter.setAttribute("aria-valuenow", "0");
    meter.append(element("i"));
    title.id = "track-mix-title";
    const master = makeButton("主输出", openMaster);
    master.dataset.openMasterOutput = "";
    const close = makeButton("关闭", onClose);
    close.dataset.closeTrackEffects = "";
    const back = makeButton("返回音符", returnToNotes);
    back.dataset.backToNotes = "";
    const actions = element("div", "mix-header-actions");
    actions.append(back, master, close);
    header.append(subtitle, title, meter, actions);

    const body = element("div", "track-effects-body");
    const controls = element("section", "mix-track-controls");
    const nameLabel = element("label", "mix-field");
    const name = element("input");
    name.type = "text";
    name.maxLength = 80;
    nameLabel.append(element("span", "", "轨道名称"), name);
    name.addEventListener("input", () => drafts.add(name));
    name.addEventListener("change", () => {
      const value = name.value.trim();
      if (!value || value === getTarget()?.track.name) {
        drafts.delete(name);
        render();
      } else void commit(name, "tracks.rename", () => ({ name:value }));
    });
    const instrumentField = element("div", "mix-field");
    const instrument = makeButton("", () => {
      const track = getTarget()?.track;
      if (track && canEdit()) void chooseSound(track);
    });
    instrumentField.append(element("span", "", "音源"), instrument);
    controls.append(nameLabel, instrumentField);
    const rangeVolume = bindRange(controls, "音量", 0, 1.5, 0.01, formatGain, "routes.set_state", value => ({
      state:{ volume:value },
    }));
    const automation = makeButton("音量曲线", () => {
      const owner = getTarget();
      if (!owner || !canEdit()) return;
      const points = JSON.stringify(owner.track.gain_points || []);
      openTrackGainAutomation({
        track: owner.track, getBeat:getAutomationBeat, getEnd:getProjectEndBeat,
        apply: draft => {
          if (getTarget()?.key !== owner.key || !canEdit()) throw new Error("轨道或编辑模式已改变，请重新打开曲线");
          return session.submit("routes.set_state", current => {
            if (JSON.stringify(current.gain_points || []) !== points) throw new Error("音量曲线已变化，请重新打开");
            return { state:{ gain_points:draft } };
          }, { throwOnError:true });
        },
      });
    });
    automation.setAttribute("aria-haspopup", "dialog");
    const rangePan = bindRange(controls, "声像", -1, 1, 0.01, formatPan, "routes.set_state", value => ({
      state:{ pan:value },
    }));
    const switches = element("div", "mix-track-switches");
    const routes = [["mute","静音"],["solo","独奏"]].map(([key, label]) => {
      const button = createSwitch(label, () => void commit(button, "routes.set_state", track => ({
        state:{ [key]:!track[key] },
      })));
      switches.append(button);
      return [key, button];
    });
    switches.append(automation);
    controls.append(switches);

    const rack = element("section", "mix-effects");
    const heading = element("h3", "", "内置效果");
    const rows = effects.map(createEffect);
    rack.append(heading, ...rows.map(effect => effect.row));
    const vst3=chooseVst3 && applyVst3 ? createTrackVst3({getTarget,choose:chooseVst3,apply:applyVst3,canEdit}) : null;
    const vst3Instrument=chooseVst3 && applyVst3 ? createTrackVst3({getTarget,choose:chooseVst3,apply:applyVst3,canEdit,instrument:true}) : null;
    if (vst3Instrument) controls.append(vst3Instrument.root);
    body.append(controls, rack);
    if (vst3) body.append(vst3.root);
    root.replaceChildren(header, body);
    return {
      key: target.key,
      sync(track) {
        back.hidden = !canReturnToNotes?.(track.track_id);
        title.textContent = track.name || track.track_id;
        if (!drafts.has(name) && !pending.get(name)) name.value = track.name || "";
        instrument.textContent = instrumentLabel(trackInstrumentId(track));
        instrument.setAttribute("aria-label", `${track.vst3_instrument ? "更换备用音源" : "更换音源"}：${instrument.textContent}`);
        rangeVolume.sync(track.volume ?? 0.85);
        automation.textContent = track.gain_points?.length ? `音量曲线 · ${track.gain_points.length} 点` : "音量曲线";
        rangePan.sync(track.pan ?? 0);
        for (const [key, button] of routes) button.setAttribute("aria-pressed", String(Boolean(track[key])));
        rows.forEach(effect => effect.sync(track));
        vst3?.sync(track);
        vst3Instrument?.sync(track);
      },
    };
  }

  function render() {
    const target = getTarget();
    if (!target) {
      if (view) root.replaceChildren();
      view = null;
      return;
    }
    if (view?.key !== target.key) view = mount(target);
    view.sync(target.track);
  }
  return { render };
}

function formatParameter(value, unit) {
  if (unit === "db") return `${value > 0 ? "+" : ""}${value.toFixed(1)} dB`;
  if (unit === "ms") return `${Math.round(value)} ms`;
  if (unit === "ratio") return `${value.toFixed(1)}:1`;
  return `${Math.round(value * 100)}%`;
}

function makeButton(text, action, className) {
  const button = element("button", className, text);
  button.type = "button";
  button.onclick = action;
  return button;
}

function element(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
