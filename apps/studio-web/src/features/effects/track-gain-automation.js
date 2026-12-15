const pointLimit = 256;

export function normalizeGainPoints(rows) {
  if (rows.length > pointLimit) throw new Error("最多添加 256 个音量点");
  const points = rows.map(({ beat, gain }) => {
    if (!Number.isFinite(beat) || beat < 0 || beat > 100000 || !Number.isFinite(gain) || gain < 0 || gain > 1.5) {
      throw new Error("起点须在 0–100000 拍之间，音量须在 0–150% 之间");
    }
    return { beat, gain };
  }).sort((a, b) => a.beat - b.beat);
  if (points.some((point, i) => point.beat === points[i - 1]?.beat)) throw new Error("同一拍只能有一个音量点");
  return points;
}

export function gainAtBeat(points, beat) {
  const right = points.findIndex(point => point.beat > beat);
  if (right < 0) return points.at(-1)?.gain ?? 1;
  const left = points[right - 1] || { beat:0, gain:1 };
  if (beat <= left.beat) return left.gain;
  return left.gain + (points[right].gain - left.gain) * (beat - left.beat) / (points[right].beat - left.beat);
}

export function openTrackGainAutomation({ track, getBeat, getEnd, apply }) {
  if (document.querySelector("dialog[open]")) return;
  const trigger = document.activeElement;
  const dialog = document.createElement("dialog");
  dialog.className = "settings-dialog app-dialog gain-automation-dialog";
  dialog.setAttribute("aria-labelledby", "gain-automation-title");
  dialog.innerHTML = `<form>
    <h2 id="gain-automation-title">音量曲线</h2>
    <div class="gain-automation-plot">
      <svg viewBox="0 0 360 78" preserveAspectRatio="none" role="img" aria-label="音量曲线，从 0 到 150%">
        <path d="M0 26h360M0 77h360" class="gain-automation-grid"/><path class="gain-automation-line"/>
      </svg>
    </div>
    <div class="gain-automation-points" role="group" aria-label="音量点"></div>
    <button type="button" data-add-point>在播放头添加音量点</button>
    <p>100% 为轨道原音量，最后一个点之后保持不变。</p>
    <p role="status" data-error hidden></p>
    <footer><button type="button" data-cancel>取消</button><button type="submit" class="dialog-primary">保存曲线</button></footer>
  </form>`;
  const form = dialog.querySelector("form");
  const list = dialog.querySelector(".gain-automation-points");
  const line = dialog.querySelector(".gain-automation-line");
  const error = dialog.querySelector("[data-error]");
  const add = dialog.querySelector("[data-add-point]");
  const controls = new Map();
  let busy = false;

  function readPoints() {
    return normalizeGainPoints([...controls.values()].map(({ position, percent }) => ({
      beat:position.valueAsNumber, gain:percent.valueAsNumber / 100,
    })));
  }

  function showError(message = "") {
    error.textContent = message;
    error.hidden = !message;
  }

  function draw() {
    add.disabled = busy || controls.size >= pointLimit;
    try {
      const points = readPoints();
      const end = Math.max(4, getEnd(), points.at(-1)?.beat ?? 0);
      const plot = [{beat:0,gain:gainAtBeat(points,0)}, ...points, {beat:end,gain:gainAtBeat(points,end)}];
      line.setAttribute("d", plot.map((p, index) =>
        `${index ? "L" : "M"}${(p.beat / end * 360).toFixed(2)} ${(77 - p.gain / 1.5 * 77).toFixed(2)}`).join(" "));
    } catch { line.removeAttribute("d"); }
  }

  function addRow(point) {
    const row = document.createElement("div");
    row.className = "gain-automation-point";
    row.innerHTML = `<label>起点（拍）<input type="number" min="0" max="100000" step="any" required></label>
      <label>音量（%）<input type="number" min="0" max="150" step="any" required></label>
      <button type="button" aria-label="移除音量点">移除</button>`;
    const [position, percent] = row.querySelectorAll("input");
    const remove = row.querySelector("button");
    position.value = String(point.beat);
    percent.value = String(Number((point.gain * 100).toPrecision(12)));
    controls.set(row, { position, percent });
    row.addEventListener("input", () => { showError(); draw(); });
    remove.onclick = () => { controls.delete(row); row.remove(); draw(); add.focus(); };
    list.append(row);
    return { position, percent };
  }

  function setBusy(value) {
    busy = value;
    for (const control of form.querySelectorAll("button, input")) control.disabled = value;
    draw();
  }

  for (const point of track.gain_points || []) addRow(point);
  add.onclick = () => {
    try {
      const points = readPoints();
      const beat = Math.min(100000, Math.max(0, getBeat()));
      for (const { position, percent } of controls.values()) {
        if (position.valueAsNumber === beat) { percent.focus(); percent.select(); return; }
      }
      const { percent } = addRow({ beat, gain:gainAtBeat(points,beat) });
      draw(); percent.focus(); percent.select();
    } catch (error) { showError(error.message); }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    try {
      const points = readPoints();
      showError();
      setBusy(true);
      if (!await apply(points)) throw new Error("曲线未保存，请重试");
      dialog.close();
    } catch (error) { showError(error.message); }
    finally { if (dialog.open) setBusy(false); }
  };
  draw();
  dialog.querySelector("[data-cancel]").onclick = () => dialog.close();
  dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (trigger?.isConnected) trigger.focus({ preventScroll:true });
  }, { once:true });
  document.body.append(dialog);
  dialog.showModal();
  add.focus();
}
