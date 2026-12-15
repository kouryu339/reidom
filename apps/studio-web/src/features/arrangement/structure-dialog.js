import { projectTimeline } from "../../shared/musical-time.js";
import { upsertStructure } from "./structure-model.js";
import { bindStudioDialog } from "../../shared/studio-dialog.js";

export function openStructureDialog({
  kind,
  item,
  position,
  getProject,
  execute,
  onClose,
}) {
  const origin = getProject(),
    projectId = origin.project_id,
    epoch = origin.editing?.edit_epoch;
  const restoreFocus = document.activeElement;
  const clock = projectTimeline(origin);
  const sections = kind === "sections",
    chords = kind === "chords",
    duration = sections || chords;
  const start = item?.start_beats ?? (sections ? clock.meterAt(position).start : position);
  const meter = clock.meterAt(start);
  const variableMeter = origin.time_signatures?.length > 1;
  const lengthUnit = variableMeter ? 1 : meter.bar;
  const title = `${item ? "编辑" : "新增"}${sections ? "段落" : chords ? "和弦参照" : "标记点"}`;
  const dialog = document.createElement("dialog");
  dialog.className = "settings-dialog studio-dialog structure-dialog";
  dialog.setAttribute("aria-labelledby", "structure-dialog-title");
  dialog.innerHTML = `<form>
    <header class="studio-dialog-header"><h2 id="structure-dialog-title"></h2></header>
    <div class="studio-dialog-body">
    <label data-identity>${chords ? "和弦名称" : "名称"}<input name="name" required maxlength="${chords ? 32 : 80}"></label>
    <label data-identity>开始位置（小节）<input name="start" type="number" min="1" step="any" required></label>
    <label data-length>长度（${variableMeter ? "四分音符拍" : "小节"}）<input name="length" type="number" min="${0.03125 / lengthUnit}" step="any" required></label>
    ${chords ? "<p>和弦参照不发声，也不会改写轨道音符。</p>" : ""}</div>
    <footer class="studio-dialog-footer"><p data-dialog-status role="alert"></p>
      <button type="button" data-dialog-close>取消</button><button type="submit" class="dialog-primary">保存</button>
    </footer></form>`;
  const modal = bindStudioDialog(dialog);
  dialog.querySelector("h2").textContent = title;
  const form = dialog.querySelector("form"),
    fields = Object.fromEntries(
      ["name", "start", "length"].map((key) => [
        key,
        form.elements.namedItem(key),
      ]),
    );
  dialog.querySelector("[data-length]").hidden = !duration;
  fields.length.disabled = !duration;
  fields.name.value = item?.name || (chords ? "" : sections ? "新段落" : "新标记");
  if (chords) fields.name.placeholder = "例如 Dm7";
  // Round the displayed values only. A rename must never quantize a triplet.
  const shownStart = Number((meter.number + (start - meter.start) / meter.bar).toFixed(6));
  const beats = item?.duration_beats ?? meter.bar * (chords ? 1 : 4);
  const shownLength = Math.max(0.03125 / lengthUnit, Number((beats / lengthUnit).toFixed(6)));
  fields.start.value = shownStart;
  fields.length.value = shownLength;
  const submit = form.querySelector('[type="submit"]');
  form.onsubmit = async (event) => {
    event.preventDefault();
    const current = getProject();
    if (submit.disabled) return;
    if (
      current.project_id !== projectId ||
      current.editing?.mode !== "manual" ||
      current.editing.edit_epoch !== epoch
    ) {
      dialog.close();
      return;
    }
    submit.disabled = true;
    modal.setPending(true);
    modal.message();
    try {
      const measure = fields.start.valueAsNumber, whole = Math.floor(measure);
      const barStart = clock.beatAtPosition(`${whole}.1.1`);
      const entry = {
          id:
            item?.id ||
            `${sections ? "section" : chords ? "chord" : "marker"}-${crypto.randomUUID()}`,
          name: fields.name.value.trim(),
          start_beats: measure === shownStart ? start : barStart + (measure - whole) * clock.meterAt(barStart).bar,
          ...(duration
            ? { duration_beats: fields.length.valueAsNumber === shownLength ? beats : fields.length.valueAsNumber * lengthUnit }
            : {}),
        };
      const payload = {
        [kind]: upsertStructure(current[kind] || [], entry, duration, chords ? 32 : 80),
      };
      const saved = await execute("song.set_structure", () => {
        if (getProject().revision !== origin.revision) throw new Error("时间轴已变化，请关闭后重新编辑");
        return payload;
      }, { quiet: true });
      if (!saved) throw new Error("未保存，请重试");
      dialog.close();
    } catch (error) {
      modal.message(error.message, true);
    } finally {
      modal.setPending(false);
      submit.disabled = false;
    }
  };
  dialog.addEventListener(
    "close",
    () => {
      dialog.remove();
      if (!restoreFocus?.getClientRects().length) {
        const row = document.querySelector(sections ? "#song-structure" : chords ? "#song-chords" : "#song-markers");
        const original = item && [...row.querySelectorAll("[data-structure-id]")].find(button => button.dataset.structureId === item.id);
        (original || row.querySelector("[data-add-structure]"))?.focus({preventScroll:true});
      }
      onClose();
    },
    { once: true },
  );
  modal.show({focus:fields.name,trigger:restoreFocus});
}
