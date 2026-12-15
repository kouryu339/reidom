import { createContextMenu } from "../../shared/context-menu.js";
import { openStructureDialog } from "./structure-dialog.js";
import { positionAtBeat, projectTimeline } from "../../shared/musical-time.js";
import { openTimingDialog } from "./timing-dialog.js";
import { appendSection, sectionAtBeat } from "./section-actions.js";

export function createSongStructure({ getProject, execute, report, getBeat, reveal, notify }) {
  const root = document.querySelector("#song-structure"),
    markerRoot = document.querySelector("#song-markers"),
    chordRoot = document.querySelector("#song-chords");
  const signature = document.querySelector("[data-signature]");
  const toggleChords = document.querySelector("[data-toggle-chords]");
  const sectionActions = root.querySelector("[data-section-actions]");
  const firstMarker = document.querySelector("[data-first-marker]");
  firstMarker.onclick = () => edit("markers");
  const rows = [
    ["sections", root],
    ["markers", markerRoot],
    ["chords", chordRoot],
  ].map(([kind, row]) => ({
    kind,
    row,
    lane: row.querySelector(".section-lane"),
    viewport: row.querySelector(".section-viewport"),
    add: row.querySelector("[data-add-structure]"),
    playhead: document.createElement("i"),
  }));
  const manual = () => getProject().editing?.mode === "manual";
  const menu = createContextMenu(report, manual);
  let metrics = { width: 0, scroll: 0, ppb: 32 },
    rendered = "",
    dialogOpen = false,
    projectOwner,
    chordChoice;
  const seek = (beat) =>
    execute(
      "transport.set_state",
      { position_beats: beat },
      { quiet: true },
    );
  function edit(kind, item = null, position = getBeat()) {
    if (!manual() || dialogOpen || document.querySelector("dialog[open]")) return;
    dialogOpen = true;
    openStructureDialog({
      kind,
      item,
      position,
      getProject,
      execute,
      onClose: () => {
        dialogOpen = false;
      },
    });
  }
  signature.title = "编辑速度与拍号";
  signature.onclick = () => {
    if (!manual() || dialogOpen || document.querySelector("dialog[open]")) return;
    dialogOpen = true;
    openTimingDialog({ getProject,getBeat,execute,onClose:()=>{dialogOpen=false;} });
  };
  toggleChords.onclick = () => {
    chordChoice = chordRoot.hidden;
    renderTimeline();
  };
  sectionActions.onclick = event => {
    const item = sectionAtBeat(getProject().sections,getBeat());
    if (item && manual()) menu.open(event,actionsFor("sections",item),sectionActions);
  };
  for (const { kind, lane, add, playhead } of rows) {
    playhead.className = "structure-playhead";
    playhead.setAttribute("aria-hidden","true");
    add.onclick = () => edit(kind);
    lane.addEventListener("dblclick", (event) => {
      if (!event.target.closest("[data-structure-id]"))
        edit(
          kind,
          null,
          Math.max(
            0,
            (event.clientX - lane.getBoundingClientRect().left) / metrics.ppb,
          ),
        );
    });
    lane.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      if (!manual()) {
        menu.close();
        return;
      }
      const item = getProject()[kind]?.find(
        (entry) =>
          entry.id ===
          event.target.closest("[data-structure-id]")?.dataset.structureId,
      );
      const position = Math.max(
        0,
        (event.clientX - lane.getBoundingClientRect().left) / metrics.ppb,
      );
      menu.open(event, actionsFor(kind,item,position));
    });
  }
  function actionsFor(kind, item, position) {
    const noun = kind === "sections" ? "段落" : kind === "chords" ? "和弦参照" : "标记点";
    return item ? [
            { label: "定位到" + noun, run: () => seek(item.start_beats) },
            ...(kind === "sections"
              ? [
                  { label:"复制此段音乐到曲尾", run:() => appendSection({getProject,execute,reveal,notify},item.id,1) },
                  { label:"在曲尾重复此段 2 遍", run:() => appendSection({getProject,execute,reveal,notify},item.id,2) },
                  {
                    label: "循环试听此段落",
                    run: () =>
                      execute(
                        "transport.set_state",
                        {
                          loop: true,
                          loop_start_beats: item.start_beats,
                          loop_end_beats:
                            item.start_beats + item.duration_beats,
                          position_beats: item.start_beats,
                          playing: true,
                        },
                        { quiet: true },
                      ),
                  },
                ]
              : []),
            { label: "编辑" + noun, run: () => edit(kind, item) },
            {
              label: "删除" + noun + "（保留音乐）",
              danger: true,
              run: () =>
                execute(
                  "song.set_structure",
                  () => ({
                    [kind]: (getProject()[kind] || []).filter(
                      (entry) => entry.id !== item.id,
                    ),
                  }),
                  { quiet: true },
                ),
            },
          ]
        : [
            {
              label: "在此处新增" + noun,
              run: () => edit(kind, null, position),
            },
          ];
  }
  function renderTimeline(
    width = metrics.width,
    scroll = metrics.scroll,
    ppb = metrics.ppb,
  ) {
    metrics = { width, scroll, ppb };
    const project = getProject(),
      sig = project.time_signatures?.[0] || { numerator: 4, denominator: 4 };
    if (projectOwner !== project.project_id) {
      projectOwner = project.project_id;
      chordChoice = undefined;
    }
    root.hidden = !manual() && !project.sections?.length;
    markerRoot.hidden = !project.markers?.length;
    firstMarker.hidden = !manual() || !markerRoot.hidden;
    chordRoot.hidden = !(chordChoice ?? Boolean(project.chords?.length));
    toggleChords.setAttribute("aria-expanded",String(!chordRoot.hidden));
    const clock = projectTimeline(project);
    const key = JSON.stringify([
      project.project_id,
      project.revision,
      project.editing?.edit_epoch,
      ppb,
    ]);
    for (const { kind, lane, viewport, add, playhead } of rows) {
      lane.style.width = width + "px";
      lane.style.setProperty("--bar-width",`${ppb * sig.numerator * 4 / sig.denominator}px`);
      if (key !== rendered) {
        lane.replaceChildren(
          ...(project[kind] || []).map((item) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className =
              kind === "sections" ? "song-section" : kind === "chords" ? "song-chord" : "song-marker";
            button.dataset.structureId = item.id;
            button.textContent = item.name;
            button.style.left = item.start_beats * ppb + "px";
            if (kind !== "markers")
              button.style.width = item.duration_beats * ppb + "px";
            button.title =
              item.name +
              " · " +
              clock.positionAt(item.start_beats) +
              (manual() ? "；双击编辑，右键或 Shift+F10 打开操作" : "");
            button.onclick = () =>
              void seek(item.start_beats).catch((error) =>
                report(error.message),
              );
            button.ondblclick = (event) => {
              event.stopPropagation();
              edit(kind, item);
            };
            button.setAttribute("aria-label", button.title);
            button.addEventListener("focus", () => {
              const left = item.start_beats * metrics.ppb;
              if (left < metrics.scroll || left >= metrics.scroll + viewport.clientWidth)
                reveal(item.start_beats);
            });
            button.addEventListener("keydown", event => {
              if (manual() && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")))
                menu.open(event,actionsFor(kind,item),button);
            });
            return button;
          }),
          playhead,
        );
      }
      viewport.scrollLeft = scroll;
      add.hidden = !manual();
    }
    signature.disabled = !manual();
    updatePlayhead(getBeat());
    rendered = key;
    if (!manual()) menu.close();
  }
  function updatePlayhead(beat) {
    const sig = projectTimeline(getProject()).meterAt(beat);
    const text = sig.numerator + "/" + sig.denominator;
    if (signature.textContent!==text) signature.textContent=text;
    for (const { playhead } of rows) playhead.style.left = beat * metrics.ppb + "px";
    sectionActions.disabled = !manual() || !sectionAtBeat(getProject().sections,beat);
    sectionActions.hidden = !manual();
  }
  return { renderTimeline, updatePlayhead };
}
export function positionFromBeat(beat, bar, denominator = 4) {
  return positionAtBeat(beat, {
    numerator: bar / (4 / denominator),
    denominator,
  }).replace(/^0+(?=\d)/, "");
}
