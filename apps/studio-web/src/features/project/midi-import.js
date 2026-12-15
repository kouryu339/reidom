const maxMidiBytes = 8 * 1024 * 1024;

export async function readMidiSource(file) {
  if (!/\.midi?$/i.test(file.name || "")) throw new Error("请选择 .mid 或 .midi 文件");
  if (!Number.isFinite(file.size) || file.size <= 0 || file.size > maxMidiBytes) {
    throw new Error("MIDI 文件必须非空且不超过 8 MiB");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length !== file.size) throw new Error("MIDI 文件读取不完整，请重新选择");
  let binary = "";
  for (let at = 0; at < bytes.length; at += 8192) binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return { file_name: file.name, data_base64: btoa(binary) };
}

export function captureMidiTarget(project, start) {
  return { projectId: project.project_id, epoch: project.editing?.edit_epoch, start };
}

export function isMidiTargetCurrent(target, project) {
  return target?.projectId === project.project_id && target.epoch === project.editing?.edit_epoch;
}

export function bindMidiPicker({ input, getTarget, onAppend, onOpen }) {
  let pending = null;
  input.addEventListener("cancel", () => { pending = null; });
  input.addEventListener("change", event => {
    const [file] = event.target.files || [];
    const pick = pending;
    pending = null;
    event.target.value = "";
    if (file && pick) void (pick.intent === "open" ? onOpen : onAppend)(file, pick.target);
  });
  return intent => {
    const target = getTarget();
    if (!target) return;
    pending = { intent, target };
    input.click();
  };
}
