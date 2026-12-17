export function createDesktopClose({
  blocked, setClosing, drainEdits, isRecording, saveProject, destroy, confirmDiscard, notify,
  drainTimeout = 8_000, saveTimeout = 12_000,
}) {
  let closing = false;

  return async (event, restart) => {
    event?.preventDefault();
    const stop = key => { notify.info(key); return key; };
    if (closing) return "closeProjectBusy";
    if (blocked()) return stop("closeProjectBusy");
    closing = true;
    setClosing(true);
    try {
      notify.busy("closeWaitingEdits");
      if (!await waitFor(drainEdits, drainTimeout)) return stop("closeEditTimeout");
      if (isRecording()) return stop("closeRecording");
      notify.busy("closeSavingProject");
      try {
        if (!await waitFor(saveProject, saveTimeout)) return stop("closeSaveTimeout");
      } catch (error) {
        if (restart) throw error;
        if (!await confirmDiscard(error)) { notify.clear(); return; }
      }
      await (restart ?? destroy)();
      notify.clear();
    } catch (error) {
      if (restart) { notify.clear(); throw error; }
      notify.error("closeFailed", error);
    } finally {
      setClosing(false);
      closing = false;
    }
  };
}

// A deadline only abandons the close attempt. The original operation still owns
// its queue slot until it settles; no mutation is cancelled, replayed or bypassed.
async function waitFor(task, timeout) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(task).then(() => true),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), timeout); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
