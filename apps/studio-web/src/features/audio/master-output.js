import { formatGain } from "./mix-values.js";
import { bindDetailsOverlay } from "../../shared/anchored-overlay.js";

export function createMasterOutput({ getProject, execute, canEdit }) {
  const root = document.querySelector("#master-output");
  const volume = root.querySelector("input"),
    mute = root.querySelector("[data-master-mute]");
  const output = root.querySelector("output");
  const panel = root.querySelector(".master-output-controls");
  const rack=document.createElement("button");
  rack.type="button";
  rack.setAttribute("aria-haspopup","dialog");
  rack.className="open-group-rack";
  const meters=document.createElement("output");
  meters.className="output-readings";
  meters.textContent="— LUFS-M   ·   — dBTP";
  panel.append(meters,rack);
  const flyout = bindDetailsOverlay(root, panel, { align: "start", gap: 10 });
  const manual = () => getProject().editing?.mode === "manual";
  const identity = () => JSON.stringify([getProject().project_id, getProject().editing?.edit_epoch]);
  rack.onclick=()=>{
    if(!canEdit()) return;
    flyout.close();
    openGroupRack({getProject,execute,canEdit,trigger:root.querySelector("summary")});
  };
  let owner = identity();
  let applying = false;
  let editingVolume = false;
  const submit = async (patch) => {
    if (!canEdit() || applying) { render(); return; }
    applying = true;
    render();
    try {
      await execute("master.set_state", patch, { quiet: true });
    } finally {
      applying = false;
      render();
    }
  };
  volume.oninput = () => {
    editingVolume = true;
    output.value = formatGain(Number(volume.value));
  };
  volume.onchange = () => {
    const applies = root.open && editingVolume && owner === identity();
    editingVolume = false;
    if (applies) void submit({ volume: Number(volume.value) });
    else render();
  };
  mute.onclick = () => void submit({ mute: !getProject().master?.mute });
  root.querySelector("[data-master-reset]").onclick = () =>
    void submit({ volume: 1, mute: false });
  function render() {
    rack.textContent=t("groupRack");
    const nextOwner = identity();
    if (nextOwner !== owner) {
      owner = nextOwner;
      flyout.close();
      editingVolume = false;
    }
    const master = getProject().master || { volume: 1, mute: false };
    if (!editingVolume && !applying) volume.value = master.volume;
    output.value = formatGain(Number(volume.value));
    mute.setAttribute("aria-pressed", String(Boolean(master.mute)));
    mute.textContent = master.mute ? "取消主静音" : "主输出静音";
    root
      .querySelectorAll("input,button")
      .forEach((control) => (control.disabled = !manual() || applying));
  }
  return { render, open() {
    flyout.open();
    root.querySelector("summary").focus();
  } };
}
import { openGroupRack } from "./group-rack.js";
import { t } from "../../shared/i18n.js";
