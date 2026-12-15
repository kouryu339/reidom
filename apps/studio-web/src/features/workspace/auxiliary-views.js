import { confirmAction, requestName } from "../../shared/dialogs.js";
import { builtinInstrumentId, findInstruments, instrumentLabel } from "../audio/instrument-catalog.js";

export function createAuxiliaryViews({
  state,
  elements: el,
  model: EDITOR_MODEL,
  helpers,
  actions,
  getters,
}) {
  const { clamp, escapeHtml, formatBeat, gridLabel, noteName, trackColor } =
    helpers;
  const {
    selectArrangementTrack,
    executeProjectCommand,
    toggleTrackControl,
    updateRouteState,
    instrumentRole,
  } = actions;
  const {
    currentTempo,
    currentTimeSignature,
    currentTrack,
    selectedTrackIds,
    selectedNoteIds,
    selectedProjectClips,
    projectNotes,
    clipNoteCount,
    routeSummary,
    trackControlButton,
  } = getters;
  function renderInspectorRack() {
    if (!el.inspectorRack) return;
    const activeTrack = currentTrack();
    const trackName = activeTrack?.name || "未选择轨道";
    el.inspectorRack.replaceChildren(
      ...EDITOR_MODEL.inspectorRack.map((section) => {
        const item = document.createElement("article");
        item.className = "rack-row";
        const value =
          section.key === "output" && activeTrack
            ? `${trackName} 输出`
            : section.value;
        item.innerHTML = `
        <span>${escapeHtml(section.label)}</span>
        <strong>${escapeHtml(value)}</strong>
      `;
        return item;
      }),
    );
  }

  function renderGlobalTracks() {
    if (!el.globalTracks) return;
    const tempo = Math.round(currentTempo());
    const signature = currentTimeSignature();
    const markers = state.project.markers?.length
      ? state.project.markers
          .slice(0, 4)
          .map(
            (marker) =>
              marker.name || `M${formatBeat(marker.start_beats || 0)}`,
          )
      : EDITOR_MODEL.globalTracks.find((track) => track.key === "marker")
          .values;
    const data = {
      marker: markers,
      signature: [signature, signature, signature, signature],
      tempo: [tempo, tempo, tempo, tempo],
    };
    el.globalTracks.replaceChildren(
      ...EDITOR_MODEL.globalTracks.map((track) => {
        const row = document.createElement("div");
        row.className = `global-track global-track-${track.key}`;
        row.innerHTML = `
        <span>${escapeHtml(track.label)}</span>
        <div>${(data[track.key] || track.values)
          .map((value) => `<b>${escapeHtml(value)}</b>`)
          .join("")}</div>
      `;
        return row;
      }),
    );
  }

  function renderTrackList() {
    el.trackList.replaceChildren(
      ...state.project.tracks.map((track, index) => {
        const item = document.createElement("article");
        const selected = selectedTrackIds().includes(track.track_id);
        item.className = `track-item${track.track_id === state.activeTrackId ? " active" : ""}${selected ? " selected" : ""}`;
        item.tabIndex = 0;
        item.draggable = true;
        item.dataset.trackId = track.track_id;
        item.dataset.trackIndex = String(index);
        item.style.setProperty(
          "--track-color",
          trackColor(index),
        );
        item.addEventListener(
          "click",
          () => void selectArrangementTrack(track.track_id),
        );
        item.addEventListener("keydown", (event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          void selectArrangementTrack(track.track_id);
        });
        item.addEventListener("dblclick", async () => {
          const name = await requestName(
            "重命名轨道",
            track.name || "MIDI 轨道",
          );
          if (name)
            await executeProjectCommand(
              "tracks.rename",
              { track_id: track.track_id, name },
              { quiet: true },
            );
        });
        item.addEventListener("dragstart", (event) => {
          event.dataTransfer.setData("text/reidom-track-index", String(index));
          event.dataTransfer.effectAllowed = "move";
        });
        item.addEventListener("dragover", (event) => event.preventDefault());
        item.addEventListener("drop", (event) => {
          event.preventDefault();
          const from = Number(
            event.dataTransfer.getData("text/reidom-track-index"),
          );
          if (Number.isInteger(from) && from !== index) {
            const source = state.project.tracks[from];
            if (source)
              void executeProjectCommand(
                "tracks.reorder",
                { track_id: source.track_id, index },
                { quiet: true },
              );
          }
        });
        item.innerHTML = `
        <span>${String(index + 1).padStart(2, "0")}</span>
        <div>
          <strong>${escapeHtml(track.name || track.track_id)}</strong>
          <small>${escapeHtml(routeSummary(track))}</small>
          <div class="track-controls" data-track-id="${escapeHtml(track.track_id)}">
            ${EDITOR_MODEL.trackControls
              .map((control) =>
                trackControlButton(
                  track.track_id,
                  control.key,
                  control.label,
                  control.title,
                ),
              )
              .join("")}
          </div>
          <div class="track-setup">
            <select class="track-instrument" aria-label="${escapeHtml(track.name || track.track_id)} 音源">
              ${instrumentOptions(track.instrument_ref || track.instrument)}
            </select>
            <button class="track-delete" title="删除轨道" aria-label="删除 ${escapeHtml(track.name || track.track_id)}">×</button>
          </div>
          <div class="track-mix">
            <label title="音量"><span>音量</span><input type="range" min="0" max="100" value="${Math.round((track.volume ?? 0.85) * 100)}" data-track-volume></label>
            <label title="声像"><span>声像</span><input type="range" min="-1" max="1" step="0.01" value="${Number(track.pan ?? 0)}" data-track-pan></label>
          </div>
        </div>
      `;
        item.querySelectorAll(".track-control").forEach((button) => {
          button.addEventListener("click", (event) => {
            event.stopPropagation();
            toggleTrackControl(track.track_id, button.dataset.control);
          });
        });
        item
          .querySelector(".track-instrument")
          ?.addEventListener("change", (event) => {
            event.stopPropagation();
            void executeProjectCommand(
              "tracks.set_instrument",
              {
                track_id: track.track_id,
                instrument: event.target.value,
                role: instrumentRole(event.target.value),
              },
              { quiet: true },
            );
          });
        item
          .querySelector("[data-track-volume]")
          ?.addEventListener("change", (event) => {
            event.stopPropagation();
            void updateRouteState(track.track_id, {
              volume: clamp(Number(event.target.value) / 100, 0, 1),
            });
          });
        item.querySelectorAll(".track-mix input").forEach((input) => {
          input.addEventListener("click", (event) => event.stopPropagation());
          input.addEventListener("pointerdown", (event) =>
            event.stopPropagation(),
          );
        });
        item
          .querySelector("[data-track-pan]")
          ?.addEventListener("change", (event) => {
            event.stopPropagation();
            void updateRouteState(track.track_id, {
              pan: clamp(Number(event.target.value), -1, 1),
            });
          });
        item
          .querySelector(".track-delete")
          ?.addEventListener("click", async (event) => {
            event.stopPropagation();
            if (
              await confirmAction(
                `删除轨道“${track.name || track.track_id}”及其全部片段？可通过撤销恢复。`,
                "删除轨道",
                "删除轨道",
              )
            ) {
              void executeProjectCommand(
                "tracks.delete",
                { track_id: track.track_id },
                { quiet: true },
              );
            }
          });
        return item;
      }),
    );
  }

  function instrumentOptions(selected) {
    const canonical = builtinInstrumentId(selected);
    const legacy = !canonical && selected
      ? `<option value="${escapeHtml(selected)}" selected>${escapeHtml(instrumentLabel(selected))}</option>`
      : "";
    return legacy + findInstruments()
      .map(
        ({id,label}) =>
          `<option value="${id}"${id === canonical ? " selected" : ""}>${label}</option>`,
      )
      .join("");
  }

  function renderControllerLanes() {
    if (!el.controllerLanes) return;
    const selected = new Set(selectedNoteIds());
    const selectedNotes = projectNotes()
      .filter((note) => selected.has(note.note_id))
      .slice(0, 8);
    el.controllerLanes.replaceChildren(
      ...EDITOR_MODEL.controllerLanes.map((lane) => {
        const values =
          lane.key === "velocity" && selectedNotes.length
            ? selectedNotes.map((note) => Number(note.velocity || 96))
            : lane.values;
        const item = document.createElement("section");
        item.className = "controller-lane";
        item.innerHTML = `
        <span>${escapeHtml(lane.label)}</span>
        <div>${values
          .map(
            (value) =>
              `<i style="height:${clamp(Number(value), 4, 127) / 1.27}%"></i>`,
          )
          .join("")}</div>
      `;
        return item;
      }),
    );
  }

  function renderRouteProperties() {
    if (!el.routeProperties) return;
    const activeTrack = currentTrack();
    const selectedClips = selectedProjectClips();
    const selectedNotes = projectNotes().filter((note) =>
      new Set(selectedNoteIds()).has(note.note_id),
    );
    const route = activeTrack;
    el.aiContext.textContent = route
      ? `${route.name || route.track_id} / ${route.region_count ?? selectedClips.length} 个片段 / ${route.note_count ?? selectedNotes.length} 个 MIDI 事件`
      : "未选择轨道";
    const dynamic = [
      { label: "轨道", value: route?.name || "无" },
      {
        label: "片段",
        value:
          route?.region_count ??
          state.project.clips.filter(
            (clip) => clip.track_id === activeTrack?.track_id,
          ).length,
      },
      {
        label: "事件",
        value: route?.note_count ?? clipNoteCount(activeTrack?.track_id || ""),
      },
      { label: "输入", value: route?.input || "全部 MIDI 输入" },
      { label: "输出", value: route?.output || "主输出" },
      { label: "自动化", value: route?.automation || "读取" },
    ];
    el.routeProperties.replaceChildren(
      ...[...dynamic, ...EDITOR_MODEL.routeProperties].map((property) => {
        const row = document.createElement("div");
        row.className = "route-property";
        row.innerHTML = `<span>${escapeHtml(property.label)}</span><strong>${escapeHtml(property.value)}</strong>`;
        return row;
      }),
    );
  }

  function renderSelectionDetails() {
    const selected = new Set(selectedNoteIds());
    const selectedNotes = projectNotes().filter((note) =>
      selected.has(note.note_id),
    );
    if (!selectedNotes.length) {
      const selectedClips = selectedProjectClips();
      if (selectedClips.length) {
        const starts = selectedClips.map((clip) =>
          Number(clip.start_beats || 0),
        );
        const ends = selectedClips.map(
          (clip) =>
            Number(clip.start_beats || 0) + Number(clip.duration_beats || 0),
        );
        el.selectionDetails.replaceChildren(
          selectionMetric("片段", selectedClips.length),
          selectionMetric(
            "范围",
            `${formatBeat(Math.min(...starts))} - ${formatBeat(Math.max(...ends))}`,
          ),
          selectionMetric(
            "长度",
            formatBeat(Math.max(...ends) - Math.min(...starts)),
          ),
          selectionMetric("轨道", selectedClips[0]?.trackName || "多轨"),
        );
        return;
      }
      el.selectionDetails.replaceChildren(
        selectionMetric("状态", "未选择"),
        selectionMetric("网格", gridLabel()),
      );
      return;
    }

    const starts = selectedNotes.map((note) => Number(note.start_beats));
    const ends = selectedNotes.map(
      (note) => Number(note.start_beats) + Number(note.duration_beats),
    );
    const pitches = selectedNotes.map((note) => Number(note.pitch));
    const velocities = selectedNotes.map((note) => Number(note.velocity || 0));
    el.selectionDetails.replaceChildren(
      selectionMetric("数量", selectedNotes.length),
      selectionMetric(
        "范围",
        `${formatBeat(Math.min(...starts))} - ${formatBeat(Math.max(...ends))}`,
      ),
      selectionMetric(
        "音高",
        `${noteName(Math.min(...pitches))} - ${noteName(Math.max(...pitches))}`,
      ),
      selectionMetric(
        "力度",
        Math.round(
          velocities.reduce((total, item) => total + item, 0) /
            velocities.length,
        ),
      ),
    );
  }

  function renderEventList() {
    const selected = new Set(selectedNoteIds());
    const rows = projectNotes()
      .filter((note) => !selected.size || selected.has(note.note_id))
      .sort((a, b) => Number(a.start_beats) - Number(b.start_beats))
      .slice(0, 10);
    if (!rows.length) {
      el.eventList.replaceChildren(emptyEventRow("未选择 MIDI 事件"));
      return;
    }
    el.eventList.replaceChildren(
      eventHeader(),
      ...rows.map((note) => {
        const row = document.createElement("div");
        row.className = "event-row";
        row.innerHTML = EDITOR_MODEL.eventColumns
          .map((column) => `<span>${escapeHtml(column.value(note))}</span>`)
          .join("");
        return row;
      }),
    );
  }

  function eventHeader() {
    const row = document.createElement("div");
    row.className = "event-row event-header";
    row.innerHTML = EDITOR_MODEL.eventColumns
      .map((column) => `<span>${escapeHtml(column.label)}</span>`)
      .join("");
    return row;
  }

  function emptyEventRow(text) {
    const row = document.createElement("div");
    row.className = "event-empty";
    row.textContent = text;
    return row;
  }

  function selectionMetric(label, value) {
    const item = document.createElement("div");
    item.className = "selection-metric";
    item.innerHTML = `<span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong>`;
    return item;
  }

  return {
    renderInspectorRack: () => {
      if (el.inspectorRack && el.inspectorRack.offsetParent !== null)
        renderInspectorRack();
    },
    renderGlobalTracks: () => {
      if (el.globalTracks && el.globalTracks.offsetParent !== null)
        renderGlobalTracks();
    },
    renderTrackList: () => {
      if (el.trackList && el.trackList.offsetParent !== null) renderTrackList();
    },
    renderControllerLanes: () => {
      if (el.controllerLanes && el.controllerLanes.offsetParent !== null)
        renderControllerLanes();
    },
    renderRouteProperties: () => {
      if (el.routeProperties && el.routeProperties.offsetParent !== null)
        renderRouteProperties();
    },
    renderSelectionDetails: () => {
      if (el.selectionDetails && el.selectionDetails.offsetParent !== null)
        renderSelectionDetails();
    },
    renderEventList: () => {
      if (el.eventList && el.eventList.offsetParent !== null) renderEventList();
    },
  };
}
