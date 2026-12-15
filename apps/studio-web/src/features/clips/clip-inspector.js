const fieldsOf = clip => [clip.name || "", clip.start_beats, clip.duration_beats].map(String);
const sameFields = (left, right) => left?.every((value, index) => value === right[index]);

export function createClipInspector({ root, getProject, getTarget, canEdit, executeCommand }) {
  if (!root) return { render() {} };
  const heading = root.querySelector("#clip-properties-title");
  const form = root.querySelector("[data-clip-form]");
  const inputs = Array.from(form.querySelectorAll("input"));
  let key = null;
  let baseline = null;
  let pending = false;

  const readDraft = () => inputs.map(input => input.value);
  function targetKey(clip) {
    if (!clip) return null;
    const { project_id, editing } = getProject();
    return JSON.stringify([project_id, editing?.edit_epoch, clip.clip_id]);
  }
  function render() {
    const clip = getTarget();
    const nextKey = targetKey(clip);
    const sameTarget = key === nextKey;
    key = nextKey;
    form.hidden = !clip;
    heading.textContent = clip?.name || "片段属性";
    if (!clip) { baseline = null; return; }
    if (sameTarget && baseline && !sameFields(baseline, readDraft())) return;
    baseline = fieldsOf(clip);
    inputs.forEach((input, index) => {
      if (input.value !== baseline[index]) input.value = baseline[index];
    });
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const clip = getTarget();
    if (!clip || !canEdit() || pending || !baseline) return;
    const [name, start, duration] = readDraft();
    const owner = targetKey(clip), expected = baseline;
    pending = true;
    try {
      const applied = await executeCommand("clips.set_properties", () => {
        const target = getTarget();
        if (!canEdit() || targetKey(target) !== owner || !sameFields(expected, fieldsOf(target))) {
          throw new Error("片段属性已变化，请重新打开后编辑");
        }
        return { clip_ids: [clip.clip_id], name: name.trim(), start_beats: Number(start), duration_beats: Number(duration) };
      });
      if (applied && targetKey(getTarget()) === owner && sameFields([name, start, duration], readDraft())) {
        baseline = null;
        render();
      }
    } finally { pending = false; }
  });
  return { render };
}
