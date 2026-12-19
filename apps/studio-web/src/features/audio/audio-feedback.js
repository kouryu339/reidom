export function peakPercent(peak) {
  return peak > 0
    ? Math.max(0, Math.min(100, ((20 * Math.log10(peak) + 60) / 60) * 100))
    : 0;
}

export function createAudioFeedback({ getService, getProject, onVst3Status, onProjectClock }) {
  let pending = false,
    unavailableUntil = 0;
  const master = document.querySelector("#master-meter");
  const update = (element, peak) => {
    if (!element) return;
    element.style.setProperty("--level", String(peakPercent(peak) / 100));
    element.dataset.clipping = String(peak >= 1);
    if (element.getAttribute("role") === "meter")
      element.setAttribute("aria-valuenow", String(Math.round(peakPercent(peak))));
  };
  const timer = setInterval(async () => {
    const service = getService();
    if (
      pending ||
      document.hidden ||
      !service?.isNative ||
      Date.now() < unavailableUntil
    )
      return;
    pending = true;
    const projectId = getProject().project_id;
    try {
      const levels = await service.audioTelemetry();
      onProjectClock?.(levels);
      if (
        projectId !== getProject().project_id ||
        levels.project_id !== projectId
      )
        return;
      update(master, Number(levels.master_peak) || 0);
      const readings=document.querySelector(".output-readings");
      if(readings) {
        const m=levels.momentary_lufs;
        const tp=levels.true_peak;
        readings.textContent=(m>-160?m.toFixed(1):"—")+" LUFS-M   ·   "+
          (tp>0?(20*Math.log10(tp)).toFixed(1):"—")+" dBTP";
      }
      onVst3Status?.(levels.vst3 || []);
      if (master)
        master.title = levels.clipping
          ? "主输出过载，请降低轨道音量"
          : `主输出 ${levels.master_peak > 0 ? (20 * Math.log10(levels.master_peak)).toFixed(1) : "−∞"} dBFS`;
      const byId = new Map(
        (levels.tracks || []).map((item) => [item.track_id, item.peak]),
      );
      document
        .querySelectorAll("[data-track-meter]")
        .forEach((meter) =>
          update(meter, byId.get(meter.dataset.trackMeter) || 0),
        );
    } catch {
      unavailableUntil = Date.now() + 2000;
    } finally {
      pending = false;
    }
  }, 120);
  return {
    destroy() {
      clearInterval(timer);
    },
  };
}
