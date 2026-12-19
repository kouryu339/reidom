export function wavExportOptions(project, fields) {
  const { loop_start_beats: start, loop_end_beats: end } = project.transport || {};
  return {
    expected_project_id: project.project_id,
    expected_revision: project.revision,
    export_mode: fields.mode === "stems" ? "stems" : "mix",
    ...(fields.mode!=="stems" && ["mp3","flac"].includes(fields.format)?{format:fields.format}:{}),
    sample_rate: Number(fields.rate),
    bit_depth: Number(fields.depth),
    tail_seconds: Number(fields.tail),
    ...(fields.scope === "loop" && end > start ? { start_beats: start, end_beats: end } : {}),
  };
}

function requestOptions(project, initialMode) {
  const dialog = document.createElement("dialog");
  dialog.className = "settings-dialog new-project-dialog app-dialog wav-export";
  dialog.setAttribute("aria-labelledby", "wav-export-title");
  dialog.innerHTML = `<form><h2 id="wav-export-title">导出音频</h2>
    <label>格式<select name="format"><option value="wav">WAV</option><option value="mp3">MP3 · 320 kbps</option><option value="flac">FLAC · 无损</option></select></label>
    <label>导出方式<select name="mode" aria-describedby="wav-stem-note"><option value="mix">整曲混音</option><option value="stems">按轨分开</option></select></label>
    <p id="wav-stem-note" hidden>区间内有音符的可听轨道各一个文件。保留轨道效果，不含主输出处理。</p>
    <label>范围<select name="scope"><option value="all">整首作品</option><option value="loop">循环区间</option></select></label>
    <div class="wav-export-format">
      <label>采样率<select name="rate"><option value="44100">44.1 kHz</option><option value="48000">48 kHz</option><option value="96000">96 kHz</option></select></label>
      <label>位深<select name="depth"><option value="24">24 bit</option><option value="16">16 bit</option></select></label>
    </div>
    <label>保留尾音（秒）<input name="tail" type="number" min="0" max="30" value="2" required></label>
    <footer><button type="button">取消</button><button type="submit" class="dialog-primary">选择保存位置</button></footer></form>`;
  const form = dialog.querySelector("form"), fields = form.elements;
  const destination = form.querySelector('[type="submit"]');
  const stemNote = dialog.querySelector("#wav-stem-note");
  const context = { project_id: project.project_id, revision: project.revision, transport: { ...project.transport } };
  fields.scope.options[1].disabled = !(context.transport.loop_end_beats > context.transport.loop_start_beats);
  fields.mode.value = initialMode === "stems" ? "stems" : "mix";
  const updateMode = () => {
    const stems = fields.mode.value === "stems";
    if(stems) fields.format.value="wav";
    fields.format.disabled=stems;
    const mp3=fields.format.value==="mp3";
    if(mp3 && fields.rate.value==="96000")fields.rate.value="48000";
    fields.rate.options[2].disabled=mp3;
    fields.depth.closest("label").hidden=mp3;
    destination.textContent = stems ? "选择保存目录" : "选择保存位置";
    stemNote.hidden = !stems;
  };
  fields.mode.onchange = updateMode;
  fields.format.onchange = updateMode;
  updateMode();
  document.body.append(dialog);
  return new Promise(resolve => {
    let result = null;
    dialog.addEventListener("close", () => { dialog.remove(); resolve(result); }, { once: true });
    form.querySelector('[type="button"]').onclick = () => dialog.close();
    form.onsubmit = event => {
      event.preventDefault();
      result = wavExportOptions(context, Object.fromEntries(new FormData(form)));
      dialog.close();
    };
    try { dialog.showModal(); }
    catch (error) { dialog.remove(); throw error; }
  });
}

export function createWavExporter({
  getService,
  getProject,
  success,
  failure,
}) {
  let busy = false;
  return async function exportWav(initialMode = "mix") {
    if (busy || document.querySelector("dialog[open]")) return;
    busy = true;
    const trigger = document.activeElement;
    let job = null,
      progress = null;
    try {
      const options = await requestOptions(getProject(), initialMode);
      if (!options) return;
      job = await getService().renderWav(options);
      if (job.cancelled) return;
      progress = document.createElement("dialog");
      progress.className = "settings-dialog new-project-dialog app-dialog wav-progress";
      progress.setAttribute("aria-labelledby", "wav-progress-title");
      progress.innerHTML = `<h2 id="wav-progress-title">正在导出 ${(options.format||"wav").toUpperCase()}</h2><progress max="1" value="0"></progress><p role="status">准备渲染…</p><button type="button">取消导出</button>`;
      let cancelling = false,
        cancelError = "";
      const cancel = () => {
        if (cancelling) return;
        cancelling = true;
        cancelError = "";
        progress.querySelector("button").disabled = true;
        void getService()
          .renderStatus(job.job_id, true)
          .catch((error) => {
            cancelling = false;
            cancelError = `取消失败，请重试：${error.message}`;
            if (progress.isConnected)
              progress.querySelector("button").disabled = false;
          });
      };
      progress.addEventListener("cancel", (event) => {
        event.preventDefault();
        cancel();
      });
      progress.querySelector("button").onclick = cancel;
      document.body.append(progress);
      progress.showModal();
      while (!job.complete) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        job = await getService().renderStatus(job.job_id);
        progress.querySelector("progress").value = job.progress;
        progress.querySelector("p").textContent = cancelling
          ? "正在请求取消…"
          : cancelError || `已完成 ${Math.round(job.progress * 100)}%`;
      }
      if (job.cancelled) return;
      if (!job.success) throw new Error(job.error || "导出失败");
      success(job.directory_path
        ? `已导出 ${job.file_count} 条分轨：${job.directory_path}`
        : [`已导出：${job.file_path}`,
            Number.isFinite(job.integrated_lufs) && job.integrated_lufs.toFixed(1)+" LUFS",
            Number.isFinite(job.true_peak_dbtp) && job.true_peak_dbtp.toFixed(1)+" dBTP"
          ].filter(Boolean).join(" · "));
    } catch (error) {
      if (job?.job_id && !job.complete)
        void getService()
          .renderStatus(job.job_id, true)
          .catch(() => {});
      failure(error);
    } finally {
      progress?.close();
      progress?.remove();
      busy = false;
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    }
  };
}
