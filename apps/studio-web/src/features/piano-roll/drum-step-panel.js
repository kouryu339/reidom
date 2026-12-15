import { drumStepPage, drumStepCommand } from "./drum-steps.js";
import { openDrumSample } from "../audio/drum-sample-dialog.js";
import { trackInstrumentId } from "../audio/instrument-catalog.js";

export function createDrumStepPanel({ root, getContext, execute, redrawRoll, audition }) {
  const toggle = root.querySelector("#roll-drum-steps");
  const steps = root.querySelector("#drum-step-panel");
  const list = root.querySelector(".drum-step-list");
  const label = root.querySelector(".drum-page-label");
  const previous = root.querySelector("[data-drum-back]");
  const next = root.querySelector("[data-drum-next]");
  const canvas = root.querySelector("canvas");
  let open = false, page = 0, identity, pending = null;
  function render() {
    const context = getContext();
    const instrument = trackInstrumentId(context.track);
    if (identity !== context.key || !context.drum) {
      identity = context.key;
      open = context.drum && instrument === "starter.snare";
      page = 0;
    }
    toggle.hidden = !context.drum;
    toggle.setAttribute("aria-pressed", String(open));
    steps.hidden = !open;
    canvas.hidden = open;
    root.dataset.editSurface = open ? "steps" : "notes";
    root.classList.toggle("drum-steps-open", open);
    if (!open) return;
    const focused = document.activeElement?.dataset.drumStep;
    const model = drumStepPage(context.clip, context.bar, page,context.clock,instrument);
    page = model.page;
    previous.disabled = page === 0;
    next.disabled = page + 1 >= model.total;
    label.textContent = `第 ${page + 1} 小节 / ${model.total}`;
    list.replaceChildren(...model.rows.map(row => {
      const line = document.createElement("div");
      line.className = "drum-step-row";
      line.style.setProperty("--steps", String(row.cells.length));
      const canReplacePad = context.manual && (instrument === "drums" || instrument === "drum-kit");
      const title = document.createElement(canReplacePad ? "button" : "strong");
      title.textContent = row.label;
      if (canReplacePad) {
        const current = context.track.drum_samples?.find(sample=>sample.root_pitch===row.pitch);
        title.type = "button";
        title.dataset.drumSample = String(row.pitch);
        title.title = current?.name || "更换采样";
        title.setAttribute("aria-label",`${row.label}采样：${current?.name || "内置音色"}`);
        title.onclick = () => {
          function target() {
            const now=getContext();
            if (!now.manual || now.key!==context.key || now.revision!==context.revision ||
                now.track?.track_id!==context.track.track_id) throw new Error("鼓轨已变化，请重新打开");
            return context.track.track_id;
          }
          openDrumSample({row,current,
            apply: patch => execute("tracks.set_drum_sample", () => ({track_id:target(),pitch:row.pitch,...patch}),
              {quiet:true,throwOnError:true}),
            audition: () => audition(target(),row.pitch),
            restoreFocus: () => list.querySelector(`[data-drum-sample="${row.pitch}"]`)?.focus(),
          });
        };
      }
      line.append(title);
      for (const cell of row.cells) {
        const button = document.createElement("button");
        const key = `${row.pitch}:${cell.index}`;
        button.type = "button";
        if (cell.index%4===0) button.dataset.groupStart="";
        button.dataset.drumStep = key;
        button.textContent = String(cell.index + 1);
        button.setAttribute("aria-label", `${row.label}，位置 ${cell.index + 1}`);
        button.setAttribute("aria-pressed", String(cell.ids.length > 0));
        button.disabled = !context.manual || Boolean(pending) || cell.duration < 1 / 32;
        button.onclick = () => void apply(context, row, cell);
        line.append(button);
      }
      return line;
    }));
    if (focused) [...list.querySelectorAll("button")].find(button => button.dataset.drumStep === focused)?.focus();
  }
  async function apply(context, row, cell) {
    if (pending || !context.manual) return;
    const command = drumStepCommand(context.clip, row, cell);
    if (!command) return;
    pending = identity;
    steps.setAttribute("aria-busy", "true");
    for (const button of list.querySelectorAll("button")) button.disabled = true;
    try {
      await execute(command[0], () => {
        const now = getContext();
        if (!now.manual || now.key !== context.key || now.revision !== context.revision)
          throw new Error("片段已变化，请重新点选鼓步");
        return command[1];
      }, { quiet:true });
    } finally {
      pending = null;
      steps.removeAttribute("aria-busy");
      if (open) render();
    }
  }
  toggle.onclick = () => {
    open = !open;
    render();
    if (!open) { redrawRoll(); canvas.focus(); }
    else {
      steps.tabIndex = -1;
      steps.focus();
    }
  };
  previous.onclick = () => { page -= 1; render(); };
  next.onclick = () => { page += 1; render(); };
  return { render };
}
