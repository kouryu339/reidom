import { t, onLocaleChange } from "../../shared/i18n.js";
const monitorKey = "reidom.midi.recordMonitor";
export function recordMonitorEnabled() {
  try { return localStorage.getItem(monitorKey) !== "off"; }
  catch { return true; }
}
export function createDeviceSettingsController({ dialog, service, setPending }) {
  const form = dialog.querySelector("#device-settings-form");
  const output = dialog.querySelector("#audio-output-device");
  const sampleRate = dialog.querySelector("#audio-sample-rate");
  const bufferSize = dialog.querySelector("#audio-buffer-size");
  const midiInputs = dialog.querySelector("#midi-input-list");
  const monitor = dialog.querySelector("#record-monitor");
  let savedMonitor = true;
  const diagnostic = dialog.querySelector("#device-diagnostic");
  const format = form.querySelector("[data-audio-format]");
  const hint = form.querySelector("[data-format-hint]");
  const count = form.querySelector("[data-input-count]");
  const apply = form.querySelector('[type="submit"]');
  const fields = form.querySelector("[data-device-fields]");
  const retry = form.querySelector("[data-retry-devices]");
  const status = form.querySelector("[data-device-status]");
  const message = (text = "", error = false) => { status.textContent = text; status.toggleAttribute("data-error",error); };
  let currentOutput = "", baseline = null, loadId = 0, pending = false;
  const useDeviceDefaults = () => !output.value || output.value !== currentOutput;
  const draft = () => ({
    outputDevice:output.value,
    followSystemOutput:!output.value,
    sampleRate:useDeviceDefaults() ? 0 : sampleRate.value,
    bufferSize:useDeviceDefaults() ? 0 : bufferSize.value,
    midiInputIds:[...midiInputs.querySelectorAll("input:checked")].map(input => input.value),
  });

  function option(value, label, selected) {
    const item = document.createElement("option");
    item.value = String(value);
    item.textContent = label;
    item.selected = selected;
    return item;
  }

  function render(settings) {
    const audio = settings?.audio || {};
    currentOutput = audio.output_device || "";
    const follow = audio.follow_system_output !== false;
    output.replaceChildren(
      option("", t("followSystemOutput"), follow),
      ...(audio.output_devices || []).map((device) =>
        option(device.name, device.name, !follow && device.name === currentOutput),
      ),
    );
    sampleRate.replaceChildren(
      option(0, t("deviceDefault"), !audio.sample_rate),
      ...(audio.sample_rates || []).map((rate) =>
        option(rate, `${Math.round(Number(rate))} Hz`, Number(rate) === Number(audio.sample_rate)),
      ),
    );
    bufferSize.replaceChildren(
      option(0, t("deviceDefault"), !audio.buffer_size),
      ...(audio.buffer_sizes || []).map((size) =>
        option(size, `${size} samples`, Number(size) === Number(audio.buffer_size)),
      ),
    );
    midiInputs.replaceChildren(
      ...(settings?.midi_inputs || []).map((device) => {
        const label = document.createElement("label");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.setAttribute("role","switch");
        checkbox.value = device.id;
        checkbox.checked = Boolean(device.enabled);
        label.append(checkbox, document.createTextNode(device.name));
        return label;
      }),
    );
    form.querySelector("[data-no-midi]").hidden = midiInputs.childElementCount > 0;
    diagnostic.textContent = audio.output_device
      ? t("activeAudioOutput").replace("{device}", () => audio.output_device)
      : t("noAudioOutput");
    format.textContent = [audio.sample_rate && (audio.sample_rate/1000)+" kHz",audio.buffer_size && audio.buffer_size+" samples"].filter(Boolean).join(" · ");
    if (audio.error) diagnostic.textContent += ` · ${audio.error}`;
  }
  function updateSummary(){
    const total=midiInputs.childElementCount;
    const selected=draft().midiInputIds;
    const dirty=baseline && JSON.stringify(selected)!==JSON.stringify(baseline.midiInputIds);
    count.textContent=total?t(dirty?"midiDraft":"midiCount").replace("{on}",selected.length).replace("{total}",total):t("midiAbsent");
    hint.hidden=!useDeviceDefaults();
    hint.textContent=t(output.value?"deviceChangeHint":"deviceAutoHint");
    format.hidden=Boolean(output.value && output.value!==currentOutput);
  }
  onLocaleChange(updateSummary);
  function syncControls() {
    updateSummary();
    fields.disabled = baseline === null || pending;
    sampleRate.disabled = bufferSize.disabled = useDeviceDefaults();
    apply.disabled = fields.disabled || (monitor.checked === savedMonitor && JSON.stringify(draft()) === JSON.stringify(baseline));
  }
  fields.addEventListener("change", () => { message(); syncControls(); });

  async function load() {
    const request = ++loadId;
    baseline = null;
    fields.hidden = retry.hidden = true;
    syncControls();
    message(t("readingDevices"));
    try {
      const settings = await service.deviceSettings();
      if (request !== loadId || !dialog.open) return;
      render(settings);
      monitor.checked = savedMonitor = recordMonitorEnabled();
      baseline = draft();
      fields.hidden = false;
      syncControls();
      message();
    } catch (error) {
      if (request !== loadId || !dialog.open) return;
      message(`${t("readDevicesFailed")}：${error.message || String(error)}`,true);
      retry.hidden = false;
    }
  }
  retry.addEventListener("click", load);

  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (apply.disabled || pending) return;
    const next = draft();
    pending = true; setPending(true);
    syncControls();
    message(t("applyingDevice"));
    try {
      if (JSON.stringify(next) !== JSON.stringify(baseline)) {
        render(await service.configureDevices(next));
        baseline = draft();
      }
      if (monitor.checked !== savedMonitor) {
        localStorage.setItem(monitorKey, monitor.checked ? "on" : "off");
        savedMonitor = monitor.checked;
      }
      message(t("devicesUpdated"));
    } catch (error) {
      message(`${t("applyDeviceFailed")}：${error.message || String(error)}`,true);
    } finally {
      pending = false; setPending(false);
      syncControls();
      (apply.disabled ? output : apply).focus({preventScroll:true});
    }
  });

  return { load, reset() { ++loadId; fields.hidden = retry.hidden = true; message(); } };
}
