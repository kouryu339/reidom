import { t } from "../../shared/i18n.js";
export function quickStartStage(project) {
  if (!project || project.project_id === "empty") return "no-project";
  return project.tracks.length ? "arrangement" : "no-tracks";
}

export function createQuickStart({ root, getProject, enterManual, addTrack, importMidi, create, openRecent }) {
  const fileInput = root.querySelector("input");
  const projectActions = root.querySelector("[data-start-project]");
  const trackActions = root.querySelector("[data-start-track]");
  const heading = root.querySelector("h1");
  const trackButton = root.querySelector("#empty-add-track");
  const importButton = root.querySelector("#empty-import-midi");
  let busy = false;

  async function start(operation, trigger) {
    if (busy || quickStartStage(getProject()) !== "no-tracks") return;
    const owner = getProject().project_id;
    busy = true; render();
    try {
      if (await enterManual() && getProject().project_id === owner && quickStartStage(getProject()) === "no-tracks") {
        await operation();
      }
    } finally {
      busy = false;
      render();
      if (getProject().project_id === owner && !root.hidden) trigger?.focus({ preventScroll: true });
    }
  }

  root.querySelector("[data-create-project]").onclick = create;
  root.querySelector("[data-open-recent]").onclick = openRecent;
  const addFirstTrack = () => start(addTrack, trackButton);
  trackButton.onclick = () => void addFirstTrack();
  let importOwner = null;
  importButton.onclick = () => {
    importOwner = getProject().project_id;
    fileInput.click();
  };
  fileInput.onchange = () => {
    const [file] = fileInput.files;
    fileInput.value = "";
    if (file && importOwner === getProject().project_id) void start(() => importMidi(file), importButton);
    importOwner = null;
  };

  function render() {
    const stage = quickStartStage(getProject());
    root.hidden = stage === "arrangement";
    root.dataset.stage = stage;
    projectActions.hidden = stage !== "no-project";
    trackActions.hidden = stage !== "no-tracks";
    heading.textContent = t(stage === "no-project" ? "noProject" : "emptyProject");
    trackButton.disabled = importButton.disabled = busy;
  }
  return { render, addFirstTrack, focusFirstTrack: () => {
    if (quickStartStage(getProject()) === "no-tracks") trackButton.focus({ preventScroll: true });
  } };
}
