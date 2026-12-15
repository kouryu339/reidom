import { buildChordVariation, chordSpacing } from "./chord-variation.js";
import { createClipNoteCommit } from "./clip-note-session.js";
import { keyOptions } from "./pitch-guides.js";

export function openChordVariationDialog({ getContext, execute, returnFocus, noteName, onApplied }) {
  const source = getContext();
  if (!source.manual || !source.clip || document.querySelector("dialog[open]")) return;
  const commit = createClipNoteCommit({ getContext, execute });
  const dialog = document.createElement("dialog");
  dialog.className = "settings-dialog new-project-dialog chord-variation-dialog";
  dialog.setAttribute("aria-labelledby", "chord-variation-title");
  dialog.innerHTML = `<form>
    <h2 id="chord-variation-title">和弦变奏</h2>
    <p class="variation-source"></p>
    <fieldset class="variation-options">
      <label>方式<select name="kind"><option value="arpeggio">分解和弦</option><option value="strum">扫弦</option><option value="suspension">挂留解决</option><option value="transition">属七过渡</option><option value="key-change">选区换调</option></select></label>
      <label data-direction>方向<select name="direction"><option value="up">低音到高音</option><option value="down">高音到低音</option><option value="alternate">逐组交替</option></select></label>
      <label data-spacing><span data-spacing-label>间距</span><select name="spacing"></select></label>
      <label data-key-from hidden>原调<select name="sourceKey"></select></label>
      <label data-key-to hidden>目标调<select name="targetKey"></select></label>
      <label class="variation-toggle"><input name="variation" type="checkbox"> 微调节奏与力度</label>
      <div class="variation-seed" hidden>
        <label>种子<input name="seed" type="number" min="0" max="4294967295" step="1" required></label>
        <button type="button" data-reseed>换一组</button>
      </div>
    </fieldset>
    <div class="variation-preview">
      <div class="variation-preview-head"><strong data-preview-title>首组预览</strong><span class="variation-legend">原音符 <b>变奏后</b></span></div>
      <div class="variation-axis" aria-hidden="true"><span>0</span><span data-span></span></div>
      <div class="variation-rows"></div>
      <p data-summary role="status"></p>
    </div>
    <p data-error role="alert" hidden></p>
    <footer><button type="button" data-cancel>取消</button><button type="submit" class="dialog-primary">应用变奏</button></footer>
  </form>`;
  const form = dialog.querySelector("form");
  const fields = Object.fromEntries(["kind", "direction", "spacing", "variation", "seed", "sourceKey", "targetKey"]
    .map(name => [name, form.elements.namedItem(name)]));
  const preview = dialog.querySelector(".variation-preview");
  const rows = dialog.querySelector(".variation-rows");
  const summary = dialog.querySelector("[data-summary]");
  const span = dialog.querySelector("[data-span]");
  const error = dialog.querySelector("[data-error]");
  const submit = dialog.querySelector('[type="submit"]');
  const cancel = dialog.querySelector("[data-cancel]");
  const fieldset = dialog.querySelector("fieldset");
  const seedGroup = dialog.querySelector(".variation-seed");
  const optionLabels = Object.fromEntries(["direction","spacing","key-from","key-to"].map(name => [name,dialog.querySelector(`[data-${name}]`)]));
  const spacingLabel = dialog.querySelector("[data-spacing-label]");
  const variationToggle = dialog.querySelector(".variation-toggle");
  const previewTitle = dialog.querySelector("[data-preview-title]");
  let draft = null;
  let busy = false;
  dialog.querySelector(".variation-source").textContent = source.clip.name || "当前片段";
  for (const field of [fields.sourceKey,fields.targetKey])
    field.replaceChildren(new Option("请选择", ""), ...keyOptions.map(({value,label})=>new Option(label,value)));
  fields.sourceKey.value = keyOptions.some(option=>option.value === source.keySignature) ? source.keySignature : "";

  function randomizeSeed() {
    fields.seed.value = String(crypto.getRandomValues(new Uint32Array(1))[0]);
  }
  function syncSpacing() {
    const choices = chordSpacing[fields.kind.value] ?? [];
    fields.spacing.replaceChildren(...choices.map(([id, name]) => new Option(name, id)));
    if (choices.length) fields.spacing.selectedIndex = fields.kind.value === "transition" ? 0 : 1;
  }
  function showError(message) {
    error.textContent = message;
    error.hidden = !message;
  }
  function update() {
    const kind = fields.kind.value;
    const rhythmic = kind === "arpeggio" || kind === "strum";
    optionLabels.direction.hidden = !rhythmic;
    optionLabels.spacing.hidden = kind === "key-change";
    optionLabels["key-from"].hidden = kind !== "key-change";
    optionLabels["key-to"].hidden = rhythmic || kind === "suspension";
    variationToggle.hidden = !rhythmic;
    spacingLabel.textContent = kind === "suspension" ? "解决位置" : kind === "transition" ? "占前一组" : "间距";
    seedGroup.hidden = !rhythmic || !fields.variation.checked;
    fields.seed.disabled = seedGroup.hidden;
    showError("");
    try {
      draft = buildChordVariation(source.clip, source.ids, {
        kind, direction: fields.direction.value,
        spacing: Number(fields.spacing.value), variation: rhythmic && fields.variation.checked,
        seed: fields.seed.valueAsNumber,
        sourceKey:fields.sourceKey.value, targetKey:fields.targetKey.value,
      });
      const { start, end, notes, changes, additions = [] } = draft.comparison;
      previewTitle.textContent = kind === "transition" ? "过渡预览" : "首组预览";
      span.textContent = `${Number((end - start).toFixed(3))} 拍`;
      const byId = new Map(changes.map(note => [note.note_id, note]));
      const ordered = [...notes.map(note => [note,byId.get(note.note_id) || note]),...additions.map(note => [null,note])]
        .sort((a,b) => (b[0] ?? b[1]).pitch - (a[0] ?? a[1]).pitch);
      const visible = kind === "transition"
        ? [...ordered.filter(([original]) => !original), ...ordered.filter(([original]) => original)].slice(0, 10)
        : ordered.slice(0, 10);
      rows.replaceChildren(...visible.map(([original,changed]) => renderRow(original,changed,start,end,noteName)));
      summary.textContent = `${draft.groupCount} 组 · ${draft.edits.length} 个音符` +
        (draft.additions?.length ? ` · 新增 ${draft.additions.length} 个音符` : "") +
        (draft.fitted ? " · 部分间距已缩短以留在原范围内" : "") +
        (visible.length < ordered.length ? " · 仅显示 10 个音符" : "") +
        (draft.detail ? ` · ${draft.detail}` : "");
    } catch (failure) {
      draft = null;
      showError(failure.message);
    }
    preview.hidden = !draft;
    submit.disabled = !draft;
  }

  form.addEventListener("input", event => {
    if (event.target === fields.kind) syncSpacing();
    update();
  });
  dialog.querySelector("[data-reseed]").onclick = () => { randomizeSeed(); update(); };
  cancel.onclick = () => dialog.close();
  dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || !draft) return;
    busy = true;
    fieldset.disabled = submit.disabled = cancel.disabled = true;
    showError("");
    try {
      if (await commit(draft.edits,draft.additions)) {
        dialog.close();
        onApplied?.();
      } else showError("未能应用变奏，请重试");
    } catch (failure) {
      showError(failure.message);
    } finally {
      busy = false;
      fieldset.disabled = submit.disabled = cancel.disabled = false;
    }
  };
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (returnFocus?.isConnected) returnFocus.focus();
  }, { once:true });
  randomizeSeed();
  syncSpacing();
  update();
  document.body.append(dialog);
  dialog.showModal();
  fields.kind.focus();
}

function renderRow(original, changed, start, end, noteName) {
  const row = document.createElement("div");
  row.className = "variation-preview-row";
  const pitch = document.createElement("span");
  pitch.textContent = original && changed.pitch !== undefined && original.pitch !== changed.pitch
    ? `${noteName(original.pitch)} → ${noteName(changed.pitch)}` : noteName((original ?? changed).pitch);
  const timeline = document.createElement("span");
  timeline.className = "variation-timeline";
  row.append(pitch, timeline);
  const time = position => Math.max(0, Math.min(100, (position - start) / (end - start) * 100));
  for (const [key, note] of [["before",original],["after",changed]]) {
    if (!note) continue;
    const bar = document.createElement("i");
    bar.className = `variation-${key}`;
    const at = time(note.start_beats);
    bar.style.insetInlineStart = `${at}%`;
    bar.style.inlineSize = `${time(note.start_beats + note.duration_beats) - at}%`;
    timeline.append(bar);
  }
  row.title = `${pitch.textContent}：${(changed.start_beats - start).toFixed(3)} 拍起，长 ${changed.duration_beats.toFixed(3)} 拍，力度 ${changed.velocity}`;
  return row;
}
