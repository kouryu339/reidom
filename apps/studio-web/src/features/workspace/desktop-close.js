export function createDesktopClose({
  blocked, setClosing, drainEdits, isRecording, saveProject, destroy, confirmDiscard, notify,
  drainTimeout = 8_000, saveTimeout = 12_000,
}) {
  let closing = false;

  return async event => {
    event.preventDefault();
    if (closing) return;
    if (blocked()) { notify.info("closeProjectBusy"); return; }
    closing = true;
    setClosing(true);
    try {
      notify.busy("closeWaitingEdits");
      if (!await waitFor(drainEdits, drainTimeout)) { notify.info("closeEditTimeout"); return; }
      if (isRecording()) { notify.info("closeRecording"); return; }
      notify.busy("closeSavingProject");
      try {
        if (!await waitFor(saveProject, saveTimeout)) { notify.info("closeSaveTimeout"); return; }
      } catch (error) {
        if (!await confirmDiscard(error)) { notify.clear(); return; }
      }
      await destroy();
      notify.clear();
    } catch (error) {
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
