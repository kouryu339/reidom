import { t } from '../../shared/i18n.js';

const mutationSelectors = [
  '[data-edit]', '[data-clip-action]', '[data-quick-action]:not([data-quick-action="open-editor"])',
  '[data-track-control]', '[data-control]', '[data-route-state]', '#add-track', '#import-midi', '#open-midi-project', '#mock-midi',
  '#undo-command', '#redo-command', '[data-menu-command]', '#tempo-input', '#set-loop-range',
  '[data-transport="recording"]', '[data-transport="loop"]', '[data-transport="metronome"]',
  '#track-effects-panel input', '#track-effects-panel select',
  '#track-effects-panel button:not([data-close-track-effects], [data-open-master-output], [data-back-to-notes], [data-mix-nav])',
  '#clip-inspector input', '#clip-inspector button[type="submit"]',
  '#roll-key', '#note-operations',
].join(',');

export function createEditMode({ state, service, applySnapshot, report, beforeChange = async()=>{} }) {
  const shell = document.querySelector('#app-shell');
  const button = document.querySelector('#edit-mode');
  const label = document.querySelector('#edit-mode-status');
  const heading = document.querySelector('#project-heading');
  let switching = false, reading = false;
  const writable = () => manual() && !reading && !switching;
  const manual = () => state.project?.editing?.mode === 'manual';

  async function setManual(enabled) {
    if (switching || reading) return false;
    if (manual() === enabled) return true;
    switching = true; render();
    try {
      await beforeChange();
      const snapshot = await service().setEditMode(enabled ? 'manual' : 'ai');
      state.interaction = null; state.clipInteraction = null;
      applySnapshot(snapshot);
      if (manual() !== enabled) throw new Error('未能读取新的编辑模式，请重试');
      return true;
    } catch (error) { report(`模式切换失败：${error.message}`); return false; }
    finally { switching = false; render(); }
  }
  button.addEventListener('click', () => void setManual(!manual()));

  // Capture prevents controls from opening editing flows while read-only.
  for (const type of ['click','change','submit']) document.addEventListener(type, (event) => {
    if (!writable() && event.target.closest?.(mutationSelectors)) {
      event.preventDefault(); event.stopImmediatePropagation();
    }
  }, true);

  function render() {
    const editing = manual();
    shell.dataset.editMode = editing ? 'manual' : 'ai';
    button.textContent = t(editing ? 'done' : 'manual');
    button.setAttribute('aria-pressed', String(editing));
    button.disabled = switching || !state.project?.editing;
    heading.hidden = state.project?.project_id === 'empty';
    label.hidden = !editing;
    label.textContent = t('aiPaused');
    for (const control of document.querySelectorAll(mutationSelectors)) control.disabled = !writable();
  }
  function setReading(value) {
    reading=value;
    shell.toggleAttribute("data-reading",value);
    render();
  }
  return { render, manual, writable, setReading, setManual, get reading(){return reading;}, get switching(){return switching;} };
}
