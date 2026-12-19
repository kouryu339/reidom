import { configureAssistant } from "./src/features/assistant/conversation.js";
import { initDesktopChrome } from "./src/features/workspace/desktop-chrome.js";
import { createDesktopClose } from "./src/features/workspace/desktop-close.js";
import { createWorkspaceDock } from "./src/features/workspace/workspace-dock.js";
import { locale, onLocaleChange, t } from "./src/shared/i18n.js";
import { noteGridOptions, setNoteGridOptions } from "./src/shared/note-time.js";
import { createOrbitView } from "./src/features/assistant/orbit-view.js";
import { createMusicInput } from "./src/features/assistant/music-input.js";
import { bindDetailsOverlay } from "./src/shared/anchored-overlay.js";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ReidomRuntimeBridge, ReidomService } from "./service.js";
import { createTrackMixPanel } from "./src/features/effects/track-mix-panel.js";
import { countEnabledEffects } from "./src/features/effects/effect-catalog.js";
import { createQuickActions } from "./src/features/workspace/quick-actions.js";
import { createProjectReadout, transportFacts } from "./src/features/workspace/project-readout.js";
import { createClipInspector } from "./src/features/clips/clip-inspector.js";
import { pinnedClip, reconcileDetailTargets } from "./src/features/workspace/detail-targets.js";
import { createDirtyState } from "./src/features/project/dirty-state.js";
import { createProjectSaver } from "./src/features/project/project-saver.js";
import { createSystemSettings } from "./src/features/settings/system-settings.js";
import { createStatusCenter } from "./src/shared/ui-status.js";
import { createArrangementController } from "./src/features/arrangement/arrangement-controller.js";
import { createPianoRollController } from "./src/features/piano-roll/piano-roll-controller.js";
import { createEditMode } from "./src/features/workspace/edit-mode.js";
import { createQuickStart } from "./src/features/workspace/quick-start.js";
import { bindMidiPicker, captureMidiTarget, isMidiTargetCurrent, readMidiSource } from "./src/features/project/midi-import.js";
import { createDawproject } from "./src/features/project/dawproject-export.js";
import { openScore } from "./src/features/project/score/dialog.js";
import { createMetronome } from "./src/features/workspace/metronome.js";
import { createScoreReader } from "./src/features/project/score/reader.js";
import { readDawproject } from "./src/features/project/dawproject-import.js";
import { clipToPluginNotes, openVst3Render } from "./src/features/audio/vst3-render.js";
import { openCommandPalette, workspaceCommands } from "./src/features/workspace/command-palette.js";
import { requestNewProject } from "./src/features/project/new-project-dialog.js";
import { createProjectLibrary } from "./src/features/project/project-library.js";
import { requestNewTrack } from "./src/features/project/new-track-dialog.js";
import { requestTrackSound } from "./src/features/audio/sound-picker.js";
import { isDrumTrack, trackInstrumentId } from "./src/features/audio/instrument-catalog.js";
import { createNoteClipboard } from "./src/features/piano-roll/note-clipboard.js";
import {readPhrase} from "./src/shared/note-transfer.js";
import { confirmAction } from "./src/shared/dialogs.js";
import { createAuxiliaryViews } from "./src/features/workspace/auxiliary-views.js";
import { createSongStructure } from "./src/features/arrangement/song-structure.js";
import { createAudioFeedback } from "./src/features/audio/audio-feedback.js";
import { createWavExporter } from "./src/features/audio/wav-export.js";
import { createMasterOutput } from "./src/features/audio/master-output.js";
import { transportIntent } from "./src/features/audio/transport-intent.js";
import { recordMonitorEnabled } from "./src/features/settings/device-settings.js";
import { syncRecordButton } from "./src/features/arrangement/track-header.js";
import { openEditorReference, recentEdits } from "./src/features/workspace/editor-reference.js";
import { openAgentConnection } from "./src/features/project/agent-connection.js";
import { createCommandQueue, acceptsSnapshot } from "./src/shared/command-queue.js";
import { projectTimeline } from "./src/shared/musical-time.js";
import { markerAtDirection } from "./src/features/arrangement/structure-model.js";
import { createClipClipboard } from "./src/features/arrangement/clip-clipboard.js";
import { createEditorShortcuts } from "./src/features/workspace/editor-shortcuts.js";
import { createPianoRollPanel } from "./src/features/piano-roll/piano-roll-panel.js";
import { createNoteWritingPreferences } from "./src/features/piano-roll/note-writing.js";
import { openChordVariationDialog } from "./src/features/piano-roll/chord-variation-dialog.js";
import { openNoteProperties } from "./src/features/piano-roll/note-properties-dialog.js";
import { createDrumStepPanel } from "./src/features/piano-roll/drum-step-panel.js";
import { resolveEditCommand } from "./src/features/workspace/edit-actions.js";

let assistantConversation = null;

const EDITOR_MODEL = {
  transportStates: [
    { key: "loop", label: "循环", value: "开" },
    { key: "punch", label: "穿插录音", value: "关" },
    { key: "metro", label: "节拍器", value: "开" },
    { key: "sync", label: "同步", value: "内部" },
  ],
  trackControls: [
    { key: "mute", label: "静", title: "静音" },
    { key: "solo", label: "独", title: "独奏" },
  ],
  inspectorRack: [
    { key: "input", label: "输入", value: "全部 MIDI 输入" },
    { key: "output", label: "输出", value: "主输出" },
    { key: "playlist", label: "片段列表", value: "主版本" },
    { key: "insert", label: "效果器", value: "乐器 / 效果" },
    { key: "send", label: "发送", value: "辅助 / 返送" },
    { key: "group", label: "编组", value: "无" },
  ],
  routeProperties: [
    { label: "类型", value: "MIDI 轨道" },
    { label: "片段列表", value: "主版本" },
    { label: "输入", value: "全部 MIDI 输入" },
    { label: "输出", value: "主输出" },
    { label: "自动化", value: "读取" },
    { label: "延迟", value: "0 采样" },
  ],
  globalTracks: [
    { key: "marker", label: "段落", values: ["前奏", "主歌", "副歌", "尾奏"] },
    { key: "signature", label: "拍号", values: ["4/4", "4/4", "4/4", "4/4"] },
    { key: "tempo", label: "速度", values: ["96", "96", "98", "96"] },
  ],
  controllerLanes: [
    { key: "velocity", label: "力度", values: [58, 74, 91, 68, 82, 97, 73, 88] },
    { key: "cc1", label: "调制", values: [18, 28, 36, 52, 64, 58, 42, 30] },
    { key: "cc11", label: "表情", values: [72, 76, 80, 78, 70, 66, 74, 82] },
  ],
  eventColumns: [
    { key: "start", label: "起点", value: (note) => formatBeat(note.start_beats) },
    { key: "pitch", label: "音高", value: (note) => noteName(note.pitch) },
    { key: "length", label: "长度", value: (note) => formatBeat(note.duration_beats) },
    { key: "velocity", label: "力度", value: (note) => note.velocity || 0 },
    { key: "track", label: "轨道", value: (note) => note.track_id },
  ],
};

const state = {
  service: null,
  runtime: null,
  runtimeStatus: null,
  engineOnline: null,
  snapshotBundle: null,
  project: emptyProject(),
  selection: emptySelection(),
  trackControls: {},
  activeTrackId: null,
  editorOpen: false,
  editorClipId: null,
  detailPanel: null,
  inspectorClipId: null,
  effectsTrackId: null,
  effectsPanelSequence: 0,
  view: { zoomX: 1, scrollBeat: 0, pitchTop: 76, visiblePitches: 33 },
  arrangementScrollLeft: 0,
  arrangementPixelsPerBeat: 32,
  noteHitRegions: [],
  velocityHitRegions: [],
  rollMetrics: null,
  interaction: null,
  clipInteraction: null,
  rangeInteraction: null,
  pendingClearSelection: null,
  recentPointerInputAt: 0,
  velocityCommandAppliedAt: 0,
  messages: [
    {
      role: "assistant",
      text: "告诉我你想创作、编配或改善什么。",
    },
  ],
};

const el = {
  appShell: document.querySelector("#app-shell"),
  toggleBrowser: document.querySelector("#toggle-browser"),
  centerWorkspace: document.querySelector("#center-workspace"),
  fileInput: document.querySelector("#midi-file"),
  projectFileInput: document.querySelector("#project-file"),
  importMidiButton: document.querySelector("#import-midi"),
  newProject: document.querySelector("#new-project"),
  openProject: document.querySelector("#open-project"),
  saveProject: document.querySelector("#save-project"),
  projectTitle: document.querySelector("#project-title"),
  trackCount: document.querySelector("#track-count"),
  noteCount: document.querySelector("#note-count"),
  tempoValue: document.querySelector("#tempo-value"),
  tempoInput: document.querySelector("#tempo-input"),
  barReadout: document.querySelector("#bar-readout"),
  transportButtons: document.querySelectorAll("[data-transport]"),
  trackList: document.querySelector("#track-list"),
  addTrack: document.querySelector("#add-track"),
  arrangementGrid: document.querySelector("#arrangement-grid"),
  timelineViewport: document.querySelector("#timeline-viewport"),
  barScale: document.querySelector("#bar-scale"),
  canvas: document.querySelector("#piano-roll"),
  hostPill: document.querySelector("#host-pill"),
  aiContext: document.querySelector("#ai-context"),
  selectionJson: document.querySelector("#selection-json"),
  publishSelection: document.querySelector("#publish-selection"),
  mockMidi: document.querySelector("#mock-midi"),
  undo: document.querySelector("#undo-command"),
  redo: document.querySelector("#redo-command"),
  exportMidi: document.querySelector("#export-midi"),
  exportWav: document.querySelector("#export-wav"),
  gridSelect: document.querySelector("#grid-select"),
  rollGrid: document.querySelector("#roll-grid-select"),
  selectionSummary: document.querySelector("#selection-summary"),
  selectionDetails: document.querySelector("#selection-details"),
  conversation: document.querySelector("#conversation"),
  eventList: document.querySelector("#event-list"),
  inspectorRack: document.querySelector("#inspector-rack"),
  globalTracks: document.querySelector("#global-tracks"),
  controllerLanes: document.querySelector("#controller-lanes"),
  routeProperties: document.querySelector("#route-properties"),
  setLoopRange: document.querySelector("#set-loop-range"),
  openSettings: document.querySelector("#system-settings"),
  settingsDialog: document.querySelector("#system-settings-dialog"),
  globalStatus: document.querySelector("#global-status"),
  clipInspector: document.querySelector("#clip-inspector"),
  contextBar: document.querySelector("#context-bar"),
  trackEffectsPanel: document.querySelector("#track-effects-panel"),
  closeClipProperties: document.querySelector("#close-clip-properties"),
};

let projectRefreshTimer = null;
let autosaveTimer = null;
let transportPollInFlight = false;
let observedAudioInterruption = 0;
let conversationConnectInFlight = null;
const statusCenter = createStatusCenter(el.globalStatus);
const orbitView = createOrbitView(el.conversation);
const workspaceDock = createWorkspaceDock({ shell: el.appShell, rail: document.querySelector("#workspace-rail") });
workspaceDock.register("assistant", {
  panel: document.querySelector("#copilot-pane"), label: "assistant",
  triggers: [document.querySelector("#dock-assistant")],
});
workspaceDock.open("assistant");
const musicInput = createMusicInput({
  canAttach: () => state.runtimeStatus?.runtime_mode !== "no-orbit",
  conversation: orbitView, getProject: () => state.project, getPlayhead: transportPositionBeats,
  getRange: () => state.selection?.range,
  reveal: () => workspaceDock.open("assistant"),
  report: message => statusCenter.error(message),
});
document.querySelector("#view-practice").onclick = event => {
  event.currentTarget.closest("details").open = false;
  musicInput.openDraft(event.currentTarget);
};
const dirtyState = createDirtyState({
  appName: "Reidom Studio",
  onChange: (dirty) => el.saveProject?.classList.toggle("dirty", dirty),
});
let systemSettings = null;
const editMode = createEditMode({ state, service: () => state.service,
  applySnapshot: bundle => {
    const snapshot = bundle?.ui_snapshot;
    if (!acceptsSnapshot(state.project, snapshot?.project)) throw new Error("工程状态已改变");
    state.snapshotBundle = bundle;
    setProjectState(snapshot.project, snapshot.selection);
    render();
  },
  report: (message) => statusCenter.error(message),
  beforeChange: async()=>{
    if (state.projectSwitching) throw new Error("正在切换项目");
    cancelPianoRollInteraction();
    arrangement.cancelDrag();
    await commandQueue.idle();
  } });
const projectLibrary = createProjectLibrary({
  root: document.querySelector("#project-dock"),
  service: () => state.service, current: () => state.project,
  open: openLibraryProject, create: createNewProject, save: saveLocalProject,
  importFile: () => el.projectFileInput.click(),
});
const projectSaver = createProjectSaver({
  getProject: () => state.project,
  write: options => state.service.writeAutosave(options),
  onStatus: status => {
    if (status === "saved") dirtyState.markSaved();
    projectLibrary.status(status, status === "saveError");
  },
});
workspaceDock.register("library", {
  panel: document.querySelector("#project-dock"), label: "projectLibrary",
  triggers: [document.querySelector("#dock-library"), projectLibrary.trigger],
  onShow: projectLibrary.show,
});
const quickStart = createQuickStart({
  root: document.querySelector("#song-empty"), getProject: () => state.project,
  enterManual: () => editMode.setManual(true), addTrack, importMidi,
  create: createNewProject, openRecent: () => workspaceDock.open("library"),
});
document.querySelector("#export-project-file").addEventListener("click", exportProjectFile);
const clipInspector = createClipInspector({
  root: el.clipInspector,
  getProject: () => state.project,
  getTarget: () => state.detailPanel === "clip" ? pinnedClip(state.project, state.inspectorClipId) : null,
  canEdit: () => canEdit(),
  executeCommand: (type, payload) => executeProjectCommand(type, payload, { quiet: true }),
});
const quickActions = createQuickActions({
  root: el.contextBar,
  getProject: () => state.project,
  getSelection: () => state.selection,
  getActiveTrack: currentTrack,
  onAction: handleQuickAction,
});
const trackEffects = createTrackMixPanel({
  root: el.trackEffectsPanel,
  getTarget: trackMixTarget,
  getVoiceClips: () => state.project.clips,
  execute: (type, payload, options) => executeProjectCommand(type, payload, { quiet: true, ...options }),
  getAutomationBeat: () => snapBeat(transportPositionBeats()),
  getProjectEndBeat: projectEndBeat,
  canEdit: () => canEdit(),
  chooseSound: changeTrackSound,
  chooseVst3: bundle => state.service.chooseVst3(bundle),
  applyVst3: applyTrackVst3,
  openMaster: () => masterOutput.open(),
  canReturnToNotes: trackId => editorClip()?.track_id === trackId,
  returnToNotes: () => {
    const clip = editorClip();
    if (!clip || clip.track_id !== state.effectsTrackId) return;
    setDetailPanel("editor");
    el.canvas.focus({ preventScroll: true });
  },
  onClose: closeDetailPanel,
});

const songStructure = createSongStructure({
  getProject:()=>state.project, execute:(type,payload,options)=>executeProjectCommand(type,payload,{...options,throwOnError:true}),
  report:message=>statusCenter.error(message), notify:message=>statusCenter.success(message),
  getBeat:transportPositionBeats, reveal:beat=>arrangement.revealBeat(beat),
});
const commandQueue = createCommandQueue(()=>[state.project.project_id,state.project.editing?.edit_epoch]);
const canEdit = () => editMode.writable() && !state.projectSwitching;
const chooseMidi = bindMidiPicker({
  input: el.fileInput,
  getTarget: () => canEdit() ? captureMidiTarget(state.project, snapBeat(transportPositionBeats())) : null,
  onAppend: importMidi,
  onOpen: openMidiProject,
});
const noteClipboard = createNoteClipboard({
  getProject:() => state.project, getClipId:() => state.editorClipId,
  selectedIds:selectedNoteIds, getCursorBeat:() => snapBeat(transportPositionBeats(), state.editorOpen ? rollGridStep() : undefined),
  execute:executeProjectCommand, manual:canEdit,
  report:message => statusCenter.error(message),
  notify:message => statusCenter.success(message),
});
const clipClipboard = createClipClipboard({
  getProject: () => state.project,
  getTarget: () => ({ trackId: state.activeTrackId, beat: snapBeat(transportPositionBeats()) }),
  getSelection: selectedClipIds,
  confirmOverwrite: () => confirmAction(
    "只会替换被完整覆盖的片段。遇到部分重叠会取消整次操作；可通过撤销恢复。",
    "覆盖粘贴", "覆盖"),
  execute: executeProjectCommand,
  manual: canEdit,
  report: message => statusCenter.error(message),
  notify: message => statusCenter.success(message),
});
const shortcuts = createEditorShortcuts({
  editorOpen: () => state.editorOpen,
  manual: canEdit,
  actions: {
    save: saveProjectFile, open: () => !state.service?.host && workspaceDock.open("library"),
    newProject: () => !state.service?.host && createNewProject(),
    commands: () => !state.service?.host && showWorkspaceCommands(),
    undo: undoProject, redo: redoProject,
    play: () => runTransportAction("play"), rewind: () => runTransportAction("rewind"),
    panic: () => runTransportAction("panic"),
    help: () => openEditorReference({kind:"shortcuts",returnFocus:document.activeElement}),
    marker: jumpToMarker, cancel: cancelWorkspaceSelection,
    selectAll: (_, scope) => scope === "notes" ? selectAllNotes() : executeProjectCommand(
      "selection.set", { note_ids: [], clip_ids: state.project.clips.map(clip => clip.clip_id) }, { quiet: true },
    ),
    clipboard: (operation, scope, data) => {
      try {
        if (scope==="arrangement" && operation!=="paste" && state.editorOpen && selectedNoteIds().length)
          scope="notes";
        if (scope==="arrangement" && (operation!=="paste" || !data || clipClipboard.matches(data)))
          return clipClipboard.run(operation,{transfer:data});
        const phrase=operation==="paste" && data ? readPhrase(data.getData("text/plain")) : null;
        if (scope==="notes") {
          if (operation==="paste" && data && !phrase) return statusCenter.info("请先复制音符");
          return noteClipboard(operation,operation==="paste" ? phrase : data);
        }
        if (!phrase) return;
        if (!canEdit()) return;
        const project=state.project, track=state.activeTrackId, beat=snapBeat(transportPositionBeats());
        const target=project.clips.find(c=>c.track_id===track && beat>=c.start_beats && beat<c.start_beats+c.duration_beats);
        const notes=phrase.map(({offset_beats,...n})=>({...n,start_beats:beat+offset_beats}));
        const end=Math.max(...notes.map(n=>n.start_beats+n.duration_beats));
        if (!track || (target && end>target.start_beats+target.duration_beats+1e-8) ||
            (!target && project.clips.some(c=>c.track_id===track && c.start_beats>=beat && c.start_beats<end)))
          return statusCenter.error("请先选择有足够空间的目标轨道或片段");
        const payload=target ? {clip_id:target.clip_id,notes} : {clips:[{track_id:track,name:"MIDI",start_beats:beat,duration_beats:end-beat,notes}]};
        return executeProjectCommand(target ? "notes.paste" : "clips.paste",()=>{
          if (state.project.revision!==project.revision) throw Error("工程已变化，请重新粘贴");
          return payload;
        });
      } catch(error) {statusCenter.error(error.message);}
    },
    edit: runEditAction,
    loop: () => selectedClipIds().length && setLoopFromSelection(),
  },
});
const masterOutput = createMasterOutput({getProject:()=>state.project,execute:executeProjectCommand,canEdit});
const audioFeedback = createAudioFeedback({ getService:()=>state.service, getProject:()=>state.project,
  onProjectClock(clock) {
    projectLibrary.observe(clock.library_generation);
    if (!state.projectSwitching && clock.project_id === state.project.project_id &&
        clock.edit_epoch >= (state.project.editing?.edit_epoch ?? 0) &&
        (clock.revision > state.project.revision || clock.edit_epoch > (state.project.editing?.edit_epoch ?? 0)))
      scheduleProjectRefresh();
  },
  onVst3Status(updates) {
    let changed=false;
    for (const {track_id,status,instrument} of updates) {
      const track=state.project.tracks.find(track=>track.track_id===track_id);
      const slot=track?.[instrument ? "vst3_instrument" : "vst3"];
      if (!slot || slot.id!==status.id) continue;
      if (slot.active!==status.active || slot.has_editor!==status.has_editor ||
          Boolean(slot.dropouts)!==Boolean(status.dropouts)) {
        Object.assign(slot,{active:status.active,has_editor:status.has_editor,dropouts:status.dropouts});
        changed=true;
      }
    }
    if (changed && state.detailPanel==="effects") trackEffects.render();
  },
});
const wavExporter = createWavExporter({ getService:()=>state.service, getProject:()=>state.project, success:message=>statusCenter.success(message), failure:error=>showProjectError("音频导出失败",error) });
const noteWriting = createNoteWritingPreferences();
let seekPreview;
const playheadDrag = {
  preview(beat,gesture) {
    if (!validSeek(gesture)) return;
    seekPreview = { beat,gesture };
    renderTransportPosition();
  },
  cancel(gesture) {
    if (seekPreview?.gesture !== gesture) return;
    seekPreview = undefined;
    renderTransportPosition();
  },
  async commit(beat,gesture) {
    try {
      if (validSeek(gesture)) await executeProjectCommand("transport.set_state", () => {
        if (!validSeek(gesture)) throw new Error("播放目标已变化");
        return { position_beats:beat };
      }, { quiet:true });
    } finally {
      playheadDrag.cancel(gesture);
    }
  },
};
function validSeek({projectId,clipId}) {
  return state.project.project_id === projectId && (!clipId || (state.editorOpen && editorClip()?.clip_id===clipId));
}
function displayedSeek() {
  return seekPreview && validSeek(seekPreview.gesture) ? seekPreview.beat : undefined;
}
const pianoRoll = createPianoRollController({
  state,
  elements: { canvas: el.canvas, playhead:document.querySelector("#roll-playhead") },
  grid: rollGridStep,
  timeline: {
    read: () => arrangement.viewport(),
    pan: beat => arrangement.panTo(beat),
    zoom: (factor, x) => arrangement.zoomAt(factor, x),
  },
  executeCommand: executeProjectCommand,
  getClip: editorClip,
  noteWriting,
  canEdit,
  getProjectEndBeat: projectEndBeat,
  getTransportBeat: () => displayedSeek() ?? transportPositionBeats(),
  playheadDrag,
  getSelectedNoteIds: editorSelectedNoteIds,
  audition: (trackId,pitch,velocity) => { void state.service?.audition(trackId,pitch,velocity).catch(error=>statusCenter.error(`试听失败：${error.message}`)); },
  helpers: { clamp, noteName, roundRect, trackColor },
});
const {
  render: renderPianoRoll,
  cancelInteraction: cancelPianoRollInteraction,
  selectAllNotes,
  focusClipView,
  clampViewToProject,
} = pianoRoll;
const drumSteps = createDrumStepPanel({
  root: el.canvas.closest(".editor-panel"),
  getContext() {
    const clip = state.editorOpen ? editorClip() : null;
    const track = state.project.tracks.find(item => item.track_id === clip?.track_id);
    return {
      key: JSON.stringify([state.project.project_id, state.project.editing?.edit_epoch, clip?.clip_id, trackInstrumentId(track)]),
      clip, track, drum:isDrumTrack(track), manual:canEdit(),
      bar:currentBeatsPerBar(clip?.start_beats), revision:state.project.revision,
      clock:state.project.time_signatures?.length>1 ? projectTimeline(state.project) : null,
    };
  },
  execute: executeProjectCommand, redrawRoll: renderPianoRoll,
  audition: (trackId,pitch) => state.service.audition(trackId,pitch),
});
const pianoRollPanel = createPianoRollPanel({
  getContext:noteEditContext, execute:executeProjectCommand,
  panel: el.canvas.closest(".editor-panel"), controller: pianoRoll, currentClip: editorClip,
  trackFor: trackId => state.project.tracks.find(track => track.track_id === trackId),
  noteWriting,
  action: action => runEditAction(action, "notes"), clipboard: noteClipboard, canEdit,
  selectedNotes: editorSelectedNotes,
  getTimeline: () => projectTimeline(state.project),
  canVaryChord: () => editorSelectedNoteIds().length >= 2 &&
    !isDrumTrack(state.project.tracks.find(track => track.track_id === editorClip()?.track_id)),
  canEditNote: () => editorSelectedNoteIds().length === 1,
  editNote: returnFocus => openNoteProperties({
    getContext: noteEditContext, execute:executeProjectCommand, noteName, returnFocus,
  }),
  varyChord: returnFocus => openChordVariationDialog({
    getContext: noteEditContext,
    execute: executeProjectCommand, noteName, returnFocus,
    onApplied: () => statusCenter.success("和弦变奏已应用"),
  }),
  clearSelection: () => {
    cancelPianoRollInteraction();
    return executeProjectCommand("selection.set", { note_ids: [] }, { quiet: true });
  },
  close: closeDetailPanel, report: message => statusCenter.error(message),
});

const renderProjectReadout = createProjectReadout(document.querySelector("#project-readout"), action => {
  if (action.type === "track") openTrackEffects(action.id);
  else openClipEditor(pinnedClip(state.project,action.id),true);
});
const playheadBpm = document.querySelector("#playhead-bpm");
const playheadMeter = document.querySelector("#playhead-meter");
const arrangement = createArrangementController({
  state,
  elements: {
    arrangementGrid: el.arrangementGrid,
    timelineViewport: el.timelineViewport,
    barScale: el.barScale,
  },
  clipClipboard,
  executeCommand: executeProjectCommand,
  canEdit,
  getProjectEndBeat: projectEndBeat,
  getSelectedClipIds: selectedClipIds,
  getSelectedTrackIds: selectedTrackIds,
  getTransportBeat: transportPositionBeats,
  getBeatsPerBar: currentBeatsPerBar,
  openEditor: openClipEditor,
  toggleTrackControl,
  openTrackEffects,
  openClipProperties,
  countEnabledEffects,
  addTrack,
  reportError: message => statusCenter.error(message),
  onTimelineChange: (width,scroll,ppb) => songStructure.renderTimeline(width,scroll,ppb),
  onReferenceChange: refreshProjectReadout,
  playheadDrag,
  helpers: { clamp, escapeHtml, snapBeat, trackColor },
});
const {
  render: renderArrangement,
  syncSelectionVisuals,
  selectTrack: selectArrangementTrack,
} = arrangement;

const auxiliaryViews = createAuxiliaryViews({
  state, elements:el, model:EDITOR_MODEL,
  helpers:{clamp,escapeHtml,formatBeat,gridLabel,noteName,trackColor},
  actions:{selectArrangementTrack,executeProjectCommand,toggleTrackControl,updateRouteState,instrumentRole},
  getters:{currentTempo,currentTimeSignature,currentTrack,selectedTrackIds,selectedNoteIds,selectedProjectClips,projectNotes,clipNoteCount,routeSummary,trackControlButton},
});

const syncMetronome=createMetronome(document.querySelector('[data-transport="metronome"]'));
let readingContext;
const scoreReader=createScoreReader({
  onViewChange:reading=>{
    if (reading) {
      readingContext = {
        project: state.project.project_id, clip: state.editorOpen ? state.editorClipId : null,
        top: el.arrangementGrid.scrollTop, left: el.arrangementGrid.scrollLeft,
      };
      if (state.detailPanel) setDetailPanel(null);
    }
    editMode.setReading(reading);
    shortcuts.setSurface(reading?"score":"arrangement");
  },
  seek:beat=>playheadDrag.commit(beat,{projectId:state.project.project_id}),
  exportPDF:exportScoreFile,
  restore:()=>{
    const previous = readingContext;
    readingContext = null;
    if (previous?.project === state.project.project_id) {
      state.arrangementScrollLeft = previous.left;
      if (previous.clip && previous.clip === editorClip()?.clip_id) setDetailPanel("editor");
    }
    renderArrangement();
    if (previous?.project === state.project.project_id) el.arrangementGrid.scrollTop = previous.top;
  },
});
boot().catch(error=>statusCenter.error(String(error)));

async function boot() {
  state.service = new ReidomService();
  await state.service.hydrate();
  let closeDesktop;
  systemSettings = createSystemSettings({
    dialog:el.settingsDialog,service:state.service,invoke,
    restart: () => closeDesktop ? closeDesktop(null, () => invoke("restart_update")) : "closeProjectBusy",
    onProvidersSaved:() => void orbitView.refreshProviders(),
  });
  state.runtime = new ReidomRuntimeBridge();
  if (!state.service.host && !state.service.isNative) configureConversation();
  if (state.service.host) {
    workspaceDock.close();
    const caps=state.service.host.capabilities;
    document.documentElement.dataset.studioHost=caps.write?"editor":"viewer";
    document.documentElement.toggleAttribute("data-no-audio",!caps.audio);
    document.documentElement.toggleAttribute("data-fixed-mode",caps.mode===false);
    document.documentElement.toggleAttribute("data-no-save",caps.save===false);
    projectLibrary.trigger.disabled=true;
  }
  wireEvents();
  render();
  if (state.service.isNative) {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const windowHandle = getCurrentWindow();
    closeDesktop = createDesktopClose({
      blocked: () => state.projectSwitching || editMode.switching,
      setClosing: closing => { state.projectSwitching = closing; },
      drainEdits: commandQueue.idle,
      isRecording: () => state.project.transport?.recording,
      saveProject: saveLocalProject,
      destroy: () => windowHandle.destroy(),
      confirmDiscard: error => confirmAction(
        `${t("closeSaveFailed")} ${error?.message || String(error)}`,
        t("closeSaveFailedTitle"), t("closeWithoutSave"),
      ),
      notify: {
        busy: key => statusCenter.busy(t(key)),
        info: key => statusCenter.info(t(key), 6500),
        error: (key, error) => statusCenter.error(`${t(key)} ${error?.message || String(error)}`),
        clear: statusCenter.clear,
      },
    });
    await windowHandle.onCloseRequested(event => closeDesktop(event));
    initDesktopChrome({win:windowHandle, report:message => statusCenter.error(message)});
  } else initDesktopChrome({});
  updateHostPill();
  const initialProject = state.project;
  let recoveryError;
  const restored = await state.service.restoreAutosave().catch(error => { recoveryError = error; return null; });
  if (initialProject === state.project && !state.projectSwitching) {
    if (restored) {
      setProjectState(restored.project, restored.selection);
      render();
      dirtyState.markDirty();
      statusCenter.info("已恢复上次自动保存的工程");
    } else {
      await refreshHostContext();
    }
    if (state.service.isNative) {
      try {
        await withProjectChange(async () => {
          const target = await invoke("take_launch_target");
          if (!target) return;
          if (recoveryError) throw recoveryError;
          if (target.data_base64) {
            const restoreAI = !editMode.manual();
            if (restoreAI) await state.service.setEditMode("manual");
            try { await openMidiProjectNow(target); }
            finally {
              if (restoreAI) {
                await state.service.setEditMode("ai");
                await refreshHostContext();
              }
            }
            return;
          }
          const id = target.project ? (await state.service.importProject(target.project)).id : target.id;
          if (!id) throw new Error(t("projectImportFailed"));
          await openLibraryProjectNow(id);
          void projectLibrary.refresh();
        });
      } catch (error) {
        statusCenter.error(t("launchFailed") + " " + (error?.message || String(error)));
      }
    }
  }
  window.setInterval(refreshTransportPosition, 80);
  state.service.host?.subscribe(async()=>{
    await commandQueue.idle();
    const {snapshot_bundle:bundle}=await state.service.context();
    const ui=bundle.ui_snapshot;
    if (!acceptsSnapshot(state.project,ui.project)) return;
    state.snapshotBundle=bundle;
    setProjectState(ui.project,ui.selection);
    render();
  },error=>statusCenter.error(String(error)));
  onLocaleChange(() => { editMode.render(); projectLibrary.render(); quickStart.render(); renderTransport(); refreshProjectReadout(); renderArrangement(); pianoRollPanel.render(); updateHostPill(); });
  try {
    const status = await state.runtime.hydrate({
      onStatus: applyRuntimeStatus,
      onDiagnostic: (payload) => console.warn("AI runtime diagnostic",payload),
    });
    if (!state.runtimeStatus) applyRuntimeStatus(status);
  } catch(error) {
    console.warn("AI unavailable; DAW remains usable",error);
    statusCenter.info(t("agentDisconnected"));
  }
}

function applyRuntimeStatus(status) {
  state.runtimeStatus = status;
  updateHostPill();
  if (state.service.host || !state.service.isNative) return;
  const absent = status.runtime_mode === "no-orbit";
  document.querySelector("#without-orbit").hidden = !absent;
  el.conversation.hidden = absent;
  systemSettings.setOrbitMissing(absent);
  if (status.healthy && !absent) {
    if (!assistantConversation) configureConversation();
    void connectConversation();
  }
}

function configureConversation() {
  if (!el.conversation) return;
  assistantConversation = configureAssistant({
    conversation: orbitView, invoke, listen,
    drawDraft: musicInput.openDraft,
    getProjectId: () => state.project.project_id,
    prepareMusic: musicInput.prepareSend,
    onStateChange: scheduleProjectRefresh,
    onError: (message) => { console.warn("Orbit conversation", message); statusCenter.error(message); },
  });
}

async function connectConversation() {
  if (!assistantConversation || conversationConnectInFlight) return conversationConnectInFlight;
  conversationConnectInFlight = assistantConversation.openProject()
    .catch((error) => console.warn("Orbit conversation connection failed", error))
    .finally(() => {
      conversationConnectInFlight = null;
    });
  return conversationConnectInFlight;
}

function wireEvents() {
  const menuTrigger = id => document.querySelector(`#${id} > summary`);
  document.querySelector("#command-palette").addEventListener("click", () => showWorkspaceCommands(menuTrigger("edit-menu")));
  document.querySelectorAll("[data-menu-command]").forEach(button =>
    button.addEventListener("click", () => el[button.dataset.menuCommand].click()));
  for (const [id, menu] of [["open-recent-projects", "project-menu"], ["view-library", "view-menu"]]) {
    document.getElementById(id).addEventListener("click", () =>
      workspaceDock.open("library", menuTrigger(menu)));
  }
  document.querySelector("#view-master").addEventListener("click", () => {
    // Let the source menu close before opening the master-output popover.
    queueMicrotask(() => masterOutput.open());
  });
  el.toggleBrowser?.addEventListener("click", () => {
    const collapsed = el.appShell?.classList.toggle("browser-collapsed");
    el.toggleBrowser.setAttribute("aria-pressed", String(Boolean(collapsed)));
  });
  document.querySelector("#roll-open-sound")?.addEventListener("click", () => {
    const clip = editorClip();
    if (clip) openTrackEffects(clip.track_id);
  });
  el.closeClipProperties?.addEventListener("click", closeDetailPanel);

  el.importMidiButton?.addEventListener("click", () => chooseMidi("append"));
  document.querySelector("#open-midi-project")?.addEventListener("click", () => chooseMidi("open"));
  el.projectFileInput?.addEventListener("change", async (event) => {
    const [file] = event.target.files || [];
    if (file) await openProjectFile(file);
    event.target.value = "";
  });
  el.newProject?.addEventListener("click", () => {
    menuTrigger("project-menu").focus({preventScroll:true});
    void createNewProject();
  });
  document.addEventListener("click", (event) => {
    if (!selectedNoteIds().length || event.target.closest?.(".score-switch, #score-reader")) return;
    // Editing tools must retain their target; other surfaces dismiss note selection.
    const preservesSelection = event.composedPath().some((node) => node instanceof Element &&
      node.matches("#piano-roll, .clip-lane, .editor-tools, .editor-actions, .roll-tool-menu, .context-actions, .arrangement-context-menu, [data-edit], [data-quick-action], #clip-inspector, #command-palette, dialog"));
    if (preservesSelection) return;
    cancelPianoRollInteraction();
    void executeProjectCommand("selection.set", { note_ids: [], clip_ids: [] }, { quiet: true });
  });
  el.openProject?.addEventListener("click", () => el.projectFileInput?.click());
  el.saveProject?.addEventListener("click", saveProjectFile);

  el.arrangementGrid.addEventListener("dragover", event => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = canEdit() ? "copy" : "none";
  });
  el.arrangementGrid.addEventListener("drop", event => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    if (!canEdit()) { statusCenter.info("进入手动编辑后才能添加 MIDI 轨道"); return; }
    const files = event.dataTransfer.files;
    if (files.length !== 1) { statusCenter.info("每次请拖入一个 MIDI 文件"); return; }
    void importMidi(files[0], captureMidiTarget(state.project, arrangement.beatAtDrop(event)));
  });

  el.publishSelection.addEventListener("click", publishSelection);
  el.mockMidi.addEventListener("click", loadDemoProject);
  el.undo.addEventListener("click", undoProject);
  el.redo.addEventListener("click", redoProject);
  el.exportMidi.addEventListener("click", exportMidiFile);
  document.querySelector("#export-score").addEventListener("click", exportScoreFile);
  el.exportWav?.addEventListener("click", exportWavFile);
  el.addTrack?.addEventListener("click", addTrack);
  const importSource = document.querySelector("#import-sound-source");
  const chooseFolder = document.querySelector("#choose-source-folder");
  async function manageSource(importing) {
    if (importSource.disabled) return;
    importSource.disabled = chooseFolder.disabled = true;
    try {
      if (importing) {
        const source = await state.service.importSoundSource(t("importSoundSource"));
        if (source) statusCenter.info(`${t("sourceImported")} · ${source.label} (${source.count})`, 6500);
      } else {
        const folder = await state.service.chooseSoundPacksFolder(t("sourceFolder"));
        if (folder) statusCenter.info(`${t("soundFolderChanged")} ${folder}`, 6500);
      }
    } catch (error) { statusCenter.error(`${t("sourceActionFailed")} · ${error.message || error}`); }
    finally { importSource.disabled = chooseFolder.disabled = false; }
  }
  importSource.onclick = () => void manageSource(true);
  chooseFolder.onclick = () => void manageSource(false);
  el.openSettings.addEventListener("click", event => systemSettings.open(event.currentTarget));
  el.setLoopRange?.addEventListener("click", setLoopFromSelection);
  el.tempoInput.addEventListener("change", () => {
    const tempo = clamp(Number(el.tempoInput.value || currentTempo()), 20, 300);
    executeProjectCommand("transport.set_state", { tempo }, { quiet: true });
  });
  el.transportButtons.forEach((button) => {
    button.addEventListener("click", () => runTransportAction(button.dataset.transport));
  });
  document.querySelector("#panic-transport")?.addEventListener("click", () => runTransportAction("panic"));
  for (const menu of document.querySelectorAll("[data-chrome-menu]")) {
    bindDetailsOverlay(menu, menu.querySelector(".chrome-menu"), {
      closeOnAction:true, align:"start",
    });
  }
  for (const button of document.querySelectorAll("#connect-agent, #without-orbit button")) button.addEventListener("click", event =>
    openAgentConnection({invoke, returnFocus:event.currentTarget}));
  document.querySelector("#shortcut-reference")?.addEventListener("click", () =>
    openEditorReference({kind:"shortcuts",returnFocus:menuTrigger("help-menu")}));
  document.querySelector("#project-edit-history")?.addEventListener("click", openEditHistory);
  pianoRollPanel.bind();
  const renderGridOptions=()=>{
    const override=el.rollGrid.value;
    setNoteGridOptions(el.gridSelect,Number(el.gridSelect.value || .25),locale()==="en");
    setNoteGridOptions(el.rollGrid,Number(override),locale()==="en");
    el.rollGrid.prepend(new Option(t("followGrid")+" · "+gridLabel(),""));
    el.rollGrid.value=override;
    el.gridSelect.setAttribute("aria-label",t("noteGrid"));
    el.rollGrid.setAttribute("aria-label",t("rollGrid"));
  };
  renderGridOptions();onLocaleChange(renderGridOptions);
  el.gridSelect.addEventListener("change", () => {
    el.rollGrid.options[0].text=t("followGrid")+" · "+gridLabel();
    renderArrangement();
    if (!el.rollGrid.value) renderPianoRoll();
  });
  el.rollGrid.addEventListener("change",renderPianoRoll);
  el.arrangementGrid.addEventListener("scroll",pianoRoll.syncTimeline);
  el.arrangementGrid.addEventListener("wheel",event=>{
    if (event.ctrlKey || event.metaKey) pianoRoll.syncTimeline();
  });


  document.querySelectorAll("[data-prompt]").forEach((button) => {
    button.addEventListener("click", () => {
      el.prompt.value = button.dataset.prompt;
      el.prompt.focus();
    });
  });

  const reflow = () => { arrangement.reflow(); renderPianoRoll(); };
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(reflow).observe(el.arrangementGrid);
  } else {
    window.addEventListener("resize", reflow);
    el.toggleCopilot?.addEventListener("click", () => window.requestAnimationFrame(reflow));
  }
  shortcuts.bind();
}

async function addTrack() {
  if (state.project.project_id === "empty") {
    statusCenter.info("请先新建工程");
    return;
  }
  if (!canEdit()) return;
  const soundSession = trackSoundSession();
  const wasEmpty = state.project.tracks.length === 0;
  const owner = state.project.project_id, epoch = state.project.editing?.edit_epoch;
  const start = snapBeat(transportPositionBeats());
  const added = await requestNewTrack(state.project.tracks.length + 1, {
    listSoundPacks: () => state.service.listSoundPacks(),
    audition: soundSession.audition,
    apply: draft => executeProjectCommand("tracks.add", () => {
      soundSession.ensureCurrent();
      return {...draft, role: draft.instrument, create_clip: wasEmpty,
        ...(wasEmpty ? {start_beats: start, duration_beats: currentBeatsPerBar(start)} : {})};
    }, { quiet: true, throwOnError: true }),
  });
  if (added && wasEmpty && canEdit() && owner === state.project.project_id &&
      epoch === state.project.editing?.edit_epoch && state.project.tracks.length === 1) {
    const clip = state.project.clips.find(item => item.track_id === state.project.tracks[0].track_id);
    if (clip) openClipEditor(clip, true);
  }
}

function trackSoundSession(trackId) {
  const id = state.project.project_id, epoch = state.project.editing?.edit_epoch;
  function ensureCurrent() {
    if (!editMode.manual() || editMode.switching || state.projectSwitching ||
        id !== state.project.project_id || epoch !== state.project.editing?.edit_epoch)
      throw new Error("作品或编辑模式已改变，请关闭并重新打开音色选择。");
  }
  return {
    ensureCurrent,
    audition(instrument, soundfont) {
      ensureCurrent();
      return state.service.auditionInstrument(id, epoch, instrument, soundfont, trackId);
    },
  };
}

async function changeTrackSound(track) {
  if (!editMode.manual()) return;
  const soundSession = trackSoundSession(track.track_id);
  await requestTrackSound({
    listSoundPacks: () => state.service.listSoundPacks(),
    instrument: trackInstrumentId(track),
    sampler: track.sampler,
    soundfont: track.soundfont,
    audition: soundSession.audition,
    auditionSampler: pitch => {
      soundSession.ensureCurrent();
      return state.service.audition(track.track_id, pitch);
    },
    apply: ({instrument, sampler, soundfont}) => executeProjectCommand("tracks.set_instrument", () => {
      soundSession.ensureCurrent();
      return {track_id: track.track_id, instrument, sampler, soundfont};
    }, {quiet: true, throwOnError: true}),
  });
}

async function createClipAtPlayhead(trackId = state.activeTrackId) {
  const track = state.project.tracks.find(item => item.track_id === trackId);
  if (!track) {
    statusCenter.info("请先选择一条轨道");
    return;
  }
  await executeProjectCommand("clips.create", {
    track_id: track.track_id,
    start_beats: snapBeat(transportPositionBeats()),
    duration_beats: currentBeatsPerBar(),
    name: (track.name || "MIDI") + " 片段",
  }, { quiet: true });
}

async function handleQuickAction(action) {
  if (action === "new-track") {
    await addTrack();
    return;
  }
  if (action === "new-clip") {
    await createClipAtPlayhead();
    return;
  }
  if (action === "open-editor") {
    openSelectedClipEditor();
    return;
  }
  if (action === "clip-properties") {
    const ids = selectedClipIds();
    if (ids.length === 1) openClipProperties(ids[0]);
    return;
  }
  if (action === "effects") {
    openTrackEffects();
    return;
  }
  if (action === "loop") {
    await setLoopFromSelection();
    return;
  }
  if (["duplicate", "split", "quantize", "delete"].includes(action)) {
    await runEditAction(action);
  }
}

function openSelectedClipEditor() {
  const clip = selectedProjectClips()[0];
  if (!clip) {
    statusCenter.info("请先选择一个片段");
    return;
  }
  openClipEditor(clip, true);
}

function openClipEditor(clip, focus = false, clickedBeat) {
  if (!clip) return;
  const changedClip = state.editorClipId !== clip.clip_id;
  state.activeTrackId = clip.track_id;
  state.editorClipId = clip.clip_id;
  if (changedClip || !state.editorOpen || Number.isFinite(clickedBeat))
    focusClipView(clickedBeat);
  setDetailPanel("editor");
  render({ preserveArrangement: true });
  if (focus && !el.canvas.hidden) el.canvas.focus({ preventScroll: true });
}

function showWorkspaceCommands(focus = document.activeElement) {
  const projectId = state.project.project_id, epoch = state.project.editing?.edit_epoch;
  const clipId = selectedClipIds().length === 1 ? selectedClipIds()[0] : null;
  const trackId = currentTrack()?.track_id;
  function getCommands() {
    const { project, selection, projectSwitching } = state;
    return workspaceCommands({
      hasProject: project.project_id !== "empty", hasTracks: project.tracks.length > 0,
      hasClips: project.clips.length > 0, hasTrack: project.tracks.some(track => track.track_id === trackId),
      hasSelectedClip: Boolean(pinnedClip(project, clipId)),
      hasRange: selection?.range?.end_beats > selection?.range?.start_beats,
      playing: project.transport?.playing, manual: editMode.manual(), canEdit: canEdit(), reading:editMode.reading,
      busy: projectSwitching || editMode.switching,
      native: state.service?.isNative,
    });
  }
  const actions = {
    new: createNewProject, recent: () => workspaceDock.open("library"), save: saveProjectFile,
    "music-draft": () => musicInput.openDraft(focus),
    mode: () => editMode.setManual(!editMode.manual()),
    track: () => state.project.tracks.length ? addTrack() : quickStart.addFirstTrack(),
    clip: () => createClipAtPlayhead(trackId), notes: () => openClipEditor(pinnedClip(state.project, clipId), true),
    "midi-add": () => chooseMidi("append"), "midi-open": () => chooseMidi("open"),
    "midi-export": exportMidiFile, "wav-export": exportWavFile,
    "dawproject-export": exportDawprojectFile,
    "score-export": exportScoreFile,
    "vst3-render": () => openVst3Render({
      choose: bundle => state.service.chooseVst3(bundle),
      render: (selection,classId,music) => state.service.renderVst3(selection,classId,music),
      getMusic: () => state.project.project_id===projectId && state.project.editing?.edit_epoch===epoch ?
        clipToPluginNotes(state.project,pinnedClip(state.project,clipId)) : null,
      onSaved: result => statusCenter.success(`已导出 VST3 WAV：${result.plugin}`),
    }),
    "stems-export": () => exportWavFile("stems"),
    properties: () => openClipProperties(clipId), sound: () => openTrackEffects(trackId),
    play: () => runTransportAction("play"), rewind: () => runTransportAction("rewind"),
    loop: setLoopFromSelection, help: () => openEditorReference({kind:"shortcuts",returnFocus:focus}),
  };
  openCommandPalette({ getCommands, returnFocus: focus, invoke: action => {
    if (["new", "recent", "help"].includes(action) ||
        (state.project.project_id === projectId && state.project.editing?.edit_epoch === epoch)) return actions[action]();
    statusCenter.info("作品或编辑模式已改变，请重新打开操作面板");
  } });
}

function openClipProperties(clipId) {
  if (!pinnedClip(state.project, clipId)) return;
  state.inspectorClipId = clipId;
  setDetailPanel("clip");
  el.clipInspector.querySelector("[name='clip-name']")?.focus({ preventScroll: true });
}

function openTrackEffects(trackId = null) {
  const selectedClip = selectedProjectClips()[0];
  const targetTrackId = trackId || selectedClip?.track_id || state.activeTrackId;
  if (!targetTrackId || !state.project.tracks.some((track) => track.track_id === targetTrackId)) {
    statusCenter.info("请先选择一条轨道");
    return;
  }
  if (state.effectsTrackId !== targetTrackId || state.detailPanel !== "effects") ++state.effectsPanelSequence;
  state.effectsTrackId = targetTrackId;
  setDetailPanel("effects");
}

function trackMixTarget() {
  if (state.detailPanel !== "effects") return null;
  const { project, effectsTrackId, effectsPanelSequence } = state;
  const track = project.tracks.find(item => item.track_id === effectsTrackId);
  if (!track) return null;
  return { key: JSON.stringify([project.project_id, project.editing?.edit_epoch, effectsPanelSequence]),
    revision:project.revision, track, color:trackColor(project.tracks.indexOf(track)) };
}

async function applyTrackVst3(track,action,selection,classId,instrument=false) {
  const field=instrument ? "vst3_instrument" : "vst3";
  const owner=state.project, trackId=track.track_id;
  return commandQueue.run(async()=>{
    const now=state.project;
    if (!canEdit() || state.projectSwitching || owner.project_id!==now.project_id ||
        owner.editing?.edit_epoch!==now.editing?.edit_epoch ||
        now.tracks.find(item=>item.track_id===trackId)?.[field]?.id!==track[field]?.id)
      throw new Error("轨道或编辑状态已变化");
    const result=await state.service.trackVst3({project_id:now.project_id,revision:now.revision,
      edit_epoch:now.editing.edit_epoch,track_id:trackId,slot_id:track[field]?.id,instrument},action,selection,classId);
    if (state.project.project_id!==now.project_id || state.project.editing?.edit_epoch!==now.editing.edit_epoch)
      throw new Error("项目已切换");
    setProjectState(result.project,result.selection);
    if (result.project.revision!==now.revision) {
      dirtyState.markDirty();
      scheduleAutosave();
    }
    render();
    return true;
  });
}

function setDetailPanel(panel) {
  if (state.editorOpen && panel !== "editor") cancelPianoRollInteraction();
  state.detailPanel = panel;
  if (panel !== "effects") state.effectsTrackId = null;
  if (panel !== "clip") state.inspectorClipId = null;
  state.editorOpen = panel === "editor";
  shortcuts.setSurface(state.editorOpen ? "notes" : panel ? "detail" : "arrangement");
  if (!state.editorOpen) pianoRollPanel.closeMenu();
  trackEffects.render();
  clipInspector.render();
  renderWorkspaceShell();
  if (state.editorOpen) window.requestAnimationFrame(renderPianoRoll);
}

function closeDetailPanel() {
  const panel = state.detailPanel;
  const trackId = panel === "effects" ? state.effectsTrackId : null;
  const clipId = panel === "clip" ? state.inspectorClipId : panel === "editor" ? state.editorClipId : null;
  setDetailPanel(null);
  arrangement.focusTarget({ trackId, clipId });
}

async function refreshHostContext(renderOptions = {}) {
  const owner = state.project.project_id;
  try {
    const context = await state.service.context();
    updateHostPill(context);
    const snapshotBundle = context.snapshot_bundle;
    const uiSnapshot = snapshotBundle?.ui_snapshot;
    if (owner !== state.project.project_id) return;
    if (uiSnapshot?.project && owner !== "empty" && !acceptsSnapshot(state.project,uiSnapshot.project)) return;
    if (uiSnapshot?.project) {
      state.snapshotBundle = snapshotBundle;
      setProjectState(uiSnapshot.project, uiSnapshot.selection);
      if (!renderOptions.deferRender) render(renderOptions);
    } else if (context.active_project) {
      setProjectState(context.active_project, context.active_selection);
      if (!renderOptions.deferRender) render(renderOptions);
    }
  } catch {
    state.engineOnline = false;
    el.hostPill.textContent = t("offline");
    el.hostPill.dataset.state = "offline";
  }
}

let loadingEditHistory = false;
async function openEditHistory() {
  if (loadingEditHistory || state.projectSwitching) return;
  const projectId = state.project.project_id;
  loadingEditHistory = true;
  try {
    const log = projectId === "empty" ? null : await state.service.commandLog(projectId);
    if (state.project.project_id === projectId && !state.projectSwitching)
      openEditorReference({kind:"history",entries:recentEdits(log,projectId),returnFocus:document.querySelector("#edit-menu > summary")});
  } catch (error) {
    statusCenter.error(`${t("readEditHistoryFailed")} ${error?.message || String(error)}`);
  } finally {
    loadingEditHistory = false;
  }
}

async function importMidi(file, target = captureMidiTarget(state.project, 0)) {
  try {
    if (!isMidiTargetCurrent(target, state.project) || !canEdit()) throw new Error("作品或编辑模式已改变，请重新选取文件");
    const source = await readMidiSource(file);
    const applied = await executeProjectCommand("tracks.import_midi", () => {
      if (!isMidiTargetCurrent(target, state.project) || !canEdit())
        throw new Error("作品或编辑模式已改变，请重新选取文件");
      return { ...source, start_beats: target.start };
    }, { quiet:true, reason:"Add MIDI tracks to the current project" });
    if (!applied || !isMidiTargetCurrent(target, state.project)) return;
    arrangement.revealBeat(target.start);
    statusCenter.success(`已添加 MIDI 轨道：${file.name}（保持当前速度和拍号）`);
  } catch (error) { statusCenter.error(`MIDI 添加失败：${error.message}`); }
}

async function openMidiProject(file, target) {
  try {
    const source = await readMidiSource(file);
    if (!isMidiTargetCurrent(target, state.project) || !canEdit()) throw new Error("作品或编辑模式已改变，请重新选取文件");
    await withProjectChange(() => openMidiProjectNow(source));
  } catch (error) { statusCenter.error(`打开 MIDI 失败：${error.message}`); }
}

async function openMidiProjectNow(source) {
  let paused = false;
  const fileName = source.file_name;
  try {
    statusCenter.busy(`正在打开 ${fileName}…`);
    await saveLocalProject();
    await pauseProjectConversation();
    paused = true;
    const response = await state.service.importMidiProject(source);
    setProjectState(response.project, response.selection);
    await refreshHostContext();
    scheduleAutosave();
    dirtyState.markDirty();
    const warnings = response.snapshot_bundle?.import_report?.warnings || [];
    if (warnings.length) statusCenter.info(`已打开 ${fileName}。踏板、表情和弯音可播放；未播放的声道事件保留供 MIDI 导出。${
      response.snapshot_bundle?.import_report?.system_events_skipped ? "已跳过非声道系统事件。" : ""}`);
    else statusCenter.success(`已打开新作品：${fileName}`);
    render();
  } catch (error) {
    statusCenter.error(`打开 MIDI 失败：${error.message}`);
  } finally {
    if (paused && state.runtimeStatus?.healthy) void connectConversation();
  }
}

async function loadDemoProject() { return withProjectChange(loadDemoProjectNow); }
async function loadDemoProjectNow() {
  try {
    const response = await state.service.createDemoProject();
    setProjectState(response.project, response.selection);
    await refreshHostContext();
    scheduleAutosave();
    dirtyState.markDirty();
    statusCenter.success("示例工程已载入");
    state.messages.push({
      role: "assistant",
      text: "示例工程已载入。你可以直接编辑，也可以让我继续编曲。",
    });
    render();
  } catch (error) {
    statusCenter.error(`示例工程载入失败：${error.message}`);
    state.messages.push({ role: "assistant", text: `示例工程载入失败：${error.message}` });
    renderMessages();
  }
}

async function createNewProject() { return withProjectChange(createNewProjectNow); }
async function createNewProjectNow() {
  const response = await requestNewProject(async draft => {
    await saveLocalProject();
    try {
      await pauseProjectConversation();
      return await state.service.createProject(draft.name, draft.tempo);
    } catch (error) {
      if (state.runtimeStatus?.healthy) void connectConversation();
      throw error;
    }
  });
  if (!response) return;
  try {
    setProjectState(response.project, response.selection);
    scheduleAutosave();
    dirtyState.markDirty();
    statusCenter.success("已创建新工程");
    render();
    quickStart.focusFirstTrack();
    if (state.runtimeStatus?.healthy) void connectConversation();
  } catch (error) {
    showProjectError("新建工程失败", error);
  }
}

let importingProjectFile = false;
async function openProjectFile(file) {
  if (importingProjectFile) { statusCenter.info(t("projectImportBusy")); return; }
  importingProjectFile = true;
  try {
    statusCenter.busy(t("projectImportBusy"));
    if (file.size > 32 * 1024 * 1024) throw new Error(t("projectImportTooLarge"));
    const imported = await (/\.dawproject$/i.test(file.name) ? readDawproject(file) : file.text().then(text => {
      const content = JSON.parse(text.replace(/^\uFEFF/, ""));
      return {project:content?.project || content,warnings:[]};
    }));
    const receipt = await state.service.importProject(imported.project);
    void projectLibrary.refresh();
    const name = receipt.name || file.name;
    statusCenter.success(t("projectImported").replace("{name}",name) +
      (imported.warnings.length ? " · "+imported.warnings.join("；") : ""));
  } catch (error) {
    statusCenter.error(`${t("projectImportFailed")}：${error.message || String(error)}`);
  } finally { importingProjectFile = false; }
}

async function saveProjectFile() {
  const caps=state.service.host?.capabilities;
  if(caps && (!caps.write || caps.save===false))return exportProjectFile();
  try { await saveLocalProject(); statusCenter.success(t(caps?"savedFile":"saved")); }
  catch (error) { showProjectError("保存失败", error); }
}

async function exportProjectFile() {
  try {
    statusCenter.busy("正在保存工程…");
    const exported = await state.service.exportProject();
    downloadBlob(
      new Blob([JSON.stringify(exported, null, 2)], { type: "application/json" }),
      exported.file_name || `${state.project.name || "reidom"}.reidom`,
    );
    if(state.service.host){statusCenter.success(t("copyExported"));return;}
    await saveLocalProject();
    statusCenter.success("工程已保存");
  } catch (error) {
    showProjectError("保存工程失败", error);
  }
}

function showProjectError(prefix, error) {
  statusCenter.error(`${prefix}：${error.message}`);
  state.messages.push({ role: "assistant", text: `${prefix}：${error.message}` });
  renderMessages();
}

function scheduleAutosave() {
  if(state.service.host?.capabilities.save===false)return;
  projectLibrary.status("waiting");
  window.clearTimeout(autosaveTimer);
  const scheduled = window.setTimeout(async () => {
    await projectSaver.idle();
    if (autosaveTimer !== scheduled) return;
    saveLocalProject().catch((error) => console.warn("Autosave failed", error));
  }, 450);
  autosaveTimer = scheduled;
}

function saveLocalProject(options) {
  window.clearTimeout(autosaveTimer);
  autosaveTimer = null;
  return projectSaver.save(options);
}

async function withProjectChange(task) {
  if(state.projectSwitching)return;
  if(editMode.switching) { statusCenter.info("正在切换编辑模式，请稍后重试"); return; }
  state.projectSwitching=true;
  try {
    await commandQueue.idle();
    await projectSaver.idle();
    if (state.project.transport?.recording) { statusCenter.info("请先结束录音，再切换作品"); return; }
    return await task();
  }
  finally {state.projectSwitching=false;}
}

async function openLibraryProject(id) { return withProjectChange(()=>openLibraryProjectNow(id)); }
async function openLibraryProjectNow(id) {
  await saveLocalProject();
  await pauseProjectConversation();
  try {
    const response = await state.service.openLibraryProject(id);
    setProjectState(response.project, response.selection);
    state.interaction = null; state.clipInteraction = null;
    setDetailPanel(null);
    render();
    try {
      await saveLocalProject({ saveLibrary: false });
      statusCenter.success("已打开作品");
    } catch (error) {
      statusCenter.error(`作品已打开，但自动恢复点未写入：${error.message}`);
    }
    return true;
  } finally {
    if (state.runtimeStatus?.healthy) void connectConversation();
  }
}

async function pauseProjectConversation() {
  if (conversationConnectInFlight) await conversationConnectInFlight;
  if (orbitView.conversationId && state.runtimeStatus?.healthy) {
    const paused = await invoke("ai_pause_conversation", { args: { conversationId: orbitView.conversationId } });
    if (!paused.accepted) throw new Error("请先停止当前 AI 任务，再切换项目");
    orbitView.disconnect();
  }
}

async function publishSelection() {
  if (!state.selection.tracks.length) {
    state.messages.push({ role: "assistant", text: "还没有 MIDI 内容，请先导入文件或载入示例工程。" });
    renderMessages();
    return;
  }

  try {
    await state.service.publishMidiSelection(state.selection);
    state.messages.push({ role: "assistant", text: "选择范围已更新。" });
  } catch (error) {
    state.messages.push({ role: "assistant", text: `发布失败：${error.message}` });
  }
  renderMessages();
}

async function sendMessage(event) {
  event.preventDefault();
  const text = el.prompt.value.trim();
  if (!text) return;

  state.messages.push({ role: "user", text });
  el.prompt.value = "";
  renderMessages();

  try {
    await refreshHostContext();
    if (state.runtimeStatus?.healthy) {
      const result = await state.runtime.sendMessage(text);
      if (!result.accepted) throw new Error(result.command_id || "runtime rejected the message");
    } else throw new Error("AI Runtime is unavailable");
  } catch {
    state.messages.push({ role: "assistant", text: "暂时无法回复，请稍后再试。" });
  }
  renderMessages();
}

function updateHostPill(context = null) {
  if(state.service?.host){
    const caps=state.service.host.capabilities;
    el.hostPill.textContent=(caps.embedded?"JS":"CLI")+" · "+t(caps.write?"hostEdit":"hostView");
    el.hostPill.dataset.state="online";
    return;
  }
  const runtimeHealthy = state.runtimeStatus?.healthy;
  if (context) state.engineOnline = Boolean(context.snapshot_bundle);
  if (runtimeHealthy) {
    el.hostPill.textContent = t("ready");
    el.hostPill.dataset.state = "online";
    el.hostPill.title = state.runtimeStatus.runtime || "";
    return;
  }
  if (state.engineOnline === null && !state.runtimeStatus) {
    el.hostPill.textContent = t("boot");
    return;
  }
  if (state.engineOnline) {
    el.hostPill.textContent = t("audioReady");
    el.hostPill.dataset.state = "online";
    el.hostPill.title = state.runtimeStatus?.diagnostic || "";
    return;
  }
  el.hostPill.textContent = t("offline");
  el.hostPill.dataset.state = "offline";
  el.hostPill.title = state.runtimeStatus?.diagnostic || "";
}

function handleRuntimeFrontendEvent(payload) {
  const role = payload?.role || payload?.message?.role || payload?.author?.role;
  if (role === "user") return;
  scheduleProjectRefresh();
  const eventType = String(payload?.type || payload?.event || "").toLowerCase();
  const isComplete = Boolean(payload?.done) || eventType.includes("complete") || eventType.includes("finish");
  const text =
    payload?.message?.content ||
    payload?.assistant?.content ||
    payload?.content ||
    payload?.delta?.content ||
    "";
  const lastMessage = state.messages[state.messages.length - 1];
  if (!text) {
    if (isComplete && lastMessage?.streaming) lastMessage.streaming = false;
    return;
  }
  if (payload?.delta?.content) {
    if (lastMessage?.role === "assistant" && lastMessage.streaming) lastMessage.text += text;
    else state.messages.push({ role: "assistant", text, streaming: !isComplete });
  } else if (lastMessage?.role === "assistant" && lastMessage.streaming) {
    lastMessage.text = text;
    lastMessage.streaming = false;
  } else {
    state.messages.push({ role: "assistant", text, streaming: false });
  }
  renderMessages();
}

function scheduleProjectRefresh() {
  if (!state.service?.isNative || projectRefreshTimer!==null) return;
  projectRefreshTimer = window.setTimeout(async () => {
    try {
      const context = await state.service.context();
      const uiSnapshot = context?.snapshot_bundle?.ui_snapshot;
      const nextProject = uiSnapshot?.project;
      if (state.projectSwitching || !acceptsSnapshot(state.project,nextProject) ||
          (nextProject.revision === state.project?.revision && nextProject.editing?.edit_epoch === state.project.editing?.edit_epoch)) return;
      state.snapshotBundle = context.snapshot_bundle;
      setProjectState(nextProject, uiSnapshot.selection);
      scheduleAutosave();
      dirtyState.markDirty();
      render();
    } catch (error) {
      console.warn("Project refresh after AI event failed", error);
    } finally {
      projectRefreshTimer=null;
    }
  }, 220);
}

function setProjectState(project, selection) {
  state.playheadBeat = null;
  const changedProject = state.project?.project_id !== project?.project_id;
  if (changedProject) {
    readingContext = null;
    el.rollGrid.value = "";
    pianoRoll.unlinkTimeline();
    cancelPianoRollInteraction();
    arrangement.cancelDrag();
    state.arrangementScrollLeft = 0;
  }
  state.project = project || emptyProject();
  musicInput.stateSync(state.project);
  const wasOpen = state.detailPanel;
  if (!changedProject && state.editorOpen && !pinnedClip(state.project, state.editorClipId)) cancelPianoRollInteraction();
  Object.assign(state, reconcileDetailTargets(state.project, state, changedProject));
  if (wasOpen && !state.detailPanel) {
    pianoRollPanel.closeMenu();
    shortcuts.setSurface("arrangement");
  }
  state.selection = selection || project?.selection || emptySelection();
  reconcileActiveTrack();
}

function reconcileActiveTrack() {
  const tracks = state.project.tracks || [];
  if (!tracks.length) {
    state.activeTrackId = null;
    state.view.scrollBeat = 0;
    state.view.zoomX = 1;
    state.view.pitchTop = 84;
    return;
  }
  const selected = new Set(selectedNoteIds());
  const selectedNote = projectNotes().find((note) => selected.has(note.note_id));
  if (selectedNote) {
    state.activeTrackId = selectedNote.track_id;
    return;
  }
  if (!state.activeTrackId || !tracks.some((track) => track.track_id === state.activeTrackId)) {
    state.activeTrackId = tracks[0].track_id;
  }
  clampViewToProject();
}

async function runEditAction(action, scope = "auto") {
  if (!canEdit()) return;
  const noteIds = scope === "arrangement" ? [] : scope === "notes" ? editorSelectedNoteIds() : selectedNoteIds();
  const clipIds = scope === "notes" ? [] : selectedClipIds();
  const command = resolveEditCommand(action, {
    noteIds,
    clipIds, clips: state.project.clips, grid: noteIds.length ? rollGridStep() : Number(el.gridSelect.value || 0.25),
    playhead: transportPositionBeats(), velocity: selectedVelocityDelta,
  });
  if (command) await executeProjectCommand(...command, { quiet: true });
}

function jumpToMarker(direction) {
  const marker = markerAtDirection(state.project.markers || [], transportPositionBeats(), direction);
  if (marker) return executeProjectCommand("transport.set_state", { position_beats:marker.start_beats }, { quiet: true });
}

function cancelWorkspaceSelection() {
  cancelPianoRollInteraction();
  arrangement.cancelDrag();
  if (selectedNoteIds().length || selectedClipIds().length) {
    return executeProjectCommand("selection.set", { note_ids: [], clip_ids: [] }, { quiet: true });
  }
  setDetailPanel(null);
  render();
}

function queueProjectEdit(task) {
  if (state.projectSwitching) throw new Error(t("projectEditBlocked"));
  if (editMode.switching) throw new Error("正在切换编辑模式，请稍后再操作");
  return commandQueue.run(task);
}

async function executeProjectCommand(type, payload, options = {}) {
  try {
    return await queueProjectEdit(()=>applyProjectCommand(type,typeof payload==="function"?payload():payload,options));
  } catch(error) {
    statusCenter.error(`操作失败：${error.message}`);
    if(options.throwOnError) throw error;
  }
}

async function applyProjectCommand(type, payload, options = {}) {
  if (state.project.project_id === "empty") return;
  if (!editMode.manual() && isPersistentCommand(type, payload)) {
    statusCenter.error("进入手动编辑后才能修改作品");
    if (options.throwOnError) throw new Error("进入手动编辑后才能修改作品");
    return;
  }
  try {
    const projectId = state.project.project_id, epoch = state.project.editing?.edit_epoch;
    const baseRevision = state.project.revision, wasRecording = Boolean(state.project.transport?.recording);
    const renderOptions = { preserveArrangement: ["selection.set","transport.set_state","transport.panic","master.set_state"].includes(type) };
    const response = await state.service.executeCommand(state.project.project_id, {
      command_id: `cmd-${crypto.randomUUID()}`,
      base_revision: baseRevision,
      edit_epoch: epoch,
      source: "user",
      reason: options.reason || "",
      type,
      payload,
      preview: false,
    });
    if(state.project.project_id!==projectId || state.project.editing?.edit_epoch!==epoch || !acceptsSnapshot(state.project,response.project))
      throw new Error("工程状态已更新，已忽略旧操作回执");
    if (type === "tracks.add" || type === "tracks.import_midi" || (type === "clips.move" && payload.target_track_id))
      state.activeTrackId = response.selection?.selected_track_ids?.[0] || state.activeTrackId;
    setProjectState(response.project, response.selection);
    if (response.project.revision !== baseRevision) {
      if (wasRecording && type.startsWith("transport.")) renderOptions.preserveArrangement = false;
      scheduleAutosave();
      dirtyState.markDirty();
    }
    if (!options.quiet) {
      statusCenter.success("已更新作品");
    }
    if (wasRecording && !response.project.transport?.recording && response.project.transport?.dropped_midi_notes)
      statusCenter.info(`已结束录音，达到工程上限而未保留 ${response.project.transport.dropped_midi_notes} 个音符`);
    render(renderOptions);
    return true;
  } catch (error) {
    statusCenter.error(`操作失败：${error.message}`);
    if (options.throwOnError) throw error;
  }
}

function isPersistentCommand(type, payload) {
  if (type === "selection.set" || type === "transport.panic") return false;
  if (type !== "transport.set_state") return true;
  return payload.recording === true || ["tempo", "bpm", "loop", "loop_start_beats", "loop_end_beats", "metronome"]
    .some((key) => key in payload);
}

async function undoProject() { try {return await queueProjectEdit(undoProjectNow);}catch(error){statusCenter.error(error.message);} }
async function undoProjectNow() {
  if (state.project.project_id === "empty") return;
  try {
    const response = await state.service.undo(state.project.project_id);
    setProjectState(response.project, response.selection);
    scheduleAutosave();
    dirtyState.markDirty();
    statusCenter.success("已撤销");
    render();
  } catch (error) {
    statusCenter.error(`撤销失败：${error.message}`);
    state.messages.push({ role: "assistant", text: `Undo failed: ${error.message}` });
    renderMessages();
  }
}

async function redoProject() { try {return await queueProjectEdit(redoProjectNow);}catch(error){statusCenter.error(error.message);} }
async function redoProjectNow() {
  if (state.project.project_id === "empty") return;
  try {
    const response = await state.service.redo(state.project.project_id);
    setProjectState(response.project, response.selection);
    scheduleAutosave();
    dirtyState.markDirty();
    statusCenter.success("已重做");
    render();
  } catch (error) {
    statusCenter.error(`重做失败：${error.message}`);
    state.messages.push({ role: "assistant", text: `Redo failed: ${error.message}` });
    renderMessages();
  }
}

function exportScoreFile() {
  if (state.project.project_id === "empty" || state.projectSwitching) return;
  const project = state.project, revision = project.revision;
  openScore(project, (blob, name) => {
    if (state.projectSwitching || state.project.project_id !== project.project_id || state.project.revision !== revision)
      throw Error(t("scoreChanged"));
    downloadBlob(blob, name);
    statusCenter.success(name);
  },scoreReader.piano(),scoreReader.keysOnly(),scoreReader.showChords());
}

async function exportMidiFile() {
  const owner = captureMidiTarget(state.project);
  if (owner.projectId === "empty" || state.projectSwitching) return;
  try {
    const exported = await state.service.exportMidi(owner.projectId);
    if (!isMidiTargetCurrent(owner, state.project) || state.projectSwitching)
      throw new Error("作品或编辑模式已改变，请重新导出");
    const bytes = base64ToBytes(exported.data_base64);
    const blob = new Blob([bytes], { type: "audio/midi" });
    const fileName = exported.file_name || `${state.project.name || "reidom"}.mid`;
    downloadBlob(blob, fileName);
    statusCenter.success(`已发起下载：${fileName}`);
  } catch (error) {
    statusCenter.error(`MIDI 导出失败：${error.message}`);
  }
}

function exportDawprojectFile() {
  if (state.project.project_id === "empty" || state.projectSwitching) return;
  try {
    const { bytes, fileName } = createDawproject(state.project);
    downloadBlob(new Blob([bytes], { type:"application/zip" }), fileName);
    statusCenter.info("已发起 DAWproject 下载；到目标软件后需重新分配音源和效果。");
  } catch (error) { statusCenter.error(`DAWproject 导出失败：${error.message}`); }
}

async function exportWavFile(initialMode = "mix") {
  if (state.project.project_id === "empty") return;
  return wavExporter(initialMode);
}

function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function render(renderOptions = {}) {
  const notes = countNotes(state.selection);
  const tempo = currentTempo();
  const projectName = state.project.name || "未命名工程";

  el.projectTitle.textContent = projectName;
  pianoRollPanel.render();
  drumSteps.render();
  el.trackCount.textContent = state.project.tracks.length;
  el.noteCount.textContent = notes;
  el.tempoValue.textContent = Math.round(tempo);
  if(document.activeElement!==el.tempoInput)el.tempoInput.value = Math.round(tempo);
  if (el.aiContext) {
    el.aiContext.textContent = notes
      ? `${state.project.tracks.length} 轨 / ${notes} 音符 / ${Math.round(tempo)} BPM / 已选 ${selectedNoteIds().length} 音符 + ${selectedClipIds().length} 片段`
      : "未选择 MIDI 内容";
  }
  el.selectionSummary.textContent = `已选 ${selectedNoteIds().length} 个音符 / ${selectedClipIds().length} 个片段`;
  if (el.selectionJson) el.selectionJson.textContent = JSON.stringify(state.selection, null, 2);

  if (renderOptions.preserveArrangement) {
    syncSelectionVisuals();
  } else {
    renderTrackList();
  }
  renderWorkspaceShell();
  renderTransport();
  renderInspectorRack();
  renderGlobalTracks();
  scoreReader.sync(state.project);
  if (!renderOptions.preserveArrangement) renderArrangement();
  renderSelectionDetails();
  renderEventList();
  renderControllerLanes();
  renderRouteProperties();
  quickActions.render();
  trackEffects.render();
  clipInspector.render();
  renderMessages();
  renderPianoRoll();
  editMode.render();
  songStructure.renderTimeline();
  masterOutput.render();
  projectLibrary.render();
}

function renderWorkspaceShell() {
  editMode.render();
  quickStart.render();
  if (!el.centerWorkspace) return;
  el.centerWorkspace.classList.toggle("editor-open", state.detailPanel === "editor");
  el.centerWorkspace.classList.toggle("effects-open", state.detailPanel === "effects");
  el.centerWorkspace.classList.toggle("clip-properties-open", state.detailPanel === "clip");
  arrangement.syncSoundTarget(state.effectsTrackId);
  refreshProjectReadout();
}

function refreshProjectReadout() {
  const effectsTrack = state.detailPanel === "effects" && state.effectsTrackId;
  renderProjectReadout(state.project, effectsTrack ? { selected_track_ids:[effectsTrack] } : state.selection,
    effectsTrack ? { trackIds:[],clipIds:[] } : arrangement.referenceSelection(),
    state.editorOpen ? editorClip() : null);
}

let lastPlaybackBeat;
function renderTransportPosition() {
  const preview = displayedSeek();
  const beat = preview ?? transportPositionBeats();
  if (preview === undefined) {
    if (state.project.transport?.playing && !state.interaction && !state.clipInteraction) {
      arrangement.followPlayback(beat, lastPlaybackBeat);
      pianoRoll.followPlayback(beat, lastPlaybackBeat);
    }
    lastPlaybackBeat = state.project.transport?.playing ? beat : undefined;
  }
  scoreReader.position(beat);
  const { tempo, meter } = transportFacts(state.project,beat);
  if (playheadBpm.textContent !== tempo) playheadBpm.textContent = tempo;
  if (playheadMeter.textContent !== meter) playheadMeter.textContent = meter;
  const position = state.project.project_id === "empty" ? "—" :
    (preview === undefined ? state.project.transport?.position : null) || projectTimeline(state.project).positionAt(beat);
  if (el.barReadout.textContent !== position) el.barReadout.textContent = position;
  const playheadLeft=`${beat*state.arrangementPixelsPerBeat}px`;
  songStructure.updatePlayhead(beat);
  pianoRoll.updatePlayhead(beat);
  document.querySelectorAll(".arrangement-playhead").forEach(playhead=>playhead.style.left=playheadLeft);
}

function renderTransport() {
  const transport = state.project.transport || {};
  syncMetronome(state.project,transportPositionBeats());
  renderTransportPosition();
  el.transportButtons.forEach((button) => {
    const key = button.dataset.transport;
    const active =
      (key === "play" && transport.playing) ||
      Boolean(transport[key]);
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed",String(active));
    if (key === "play") {
      if (button.dataset.iconState !== String(Boolean(transport.playing))) {
        button.dataset.iconState = String(Boolean(transport.playing));
        button.innerHTML=transport.playing?'<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M3 2h3v12H3zM10 2h3v12h-3z"/></svg>':'<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M4 2l10 6-10 6z"/></svg>';
      }
      const label=t(transport.playing?"pause":"play");
      button.title=label+" ("+t("space")+")";
      button.setAttribute("aria-label",label);
    }
  });
  const target = transport.recording ? transport.record_track_id : null;
  document.querySelectorAll('.track-record[aria-pressed="true"]').forEach(button => {
    if (button.dataset.recordTrack !== target) syncRecordButton(button,false);
  });
  if (target) {
    const button = document.querySelector(`.track-record[data-record-track="${CSS.escape(target)}"]`);
    if (button) syncRecordButton(button,true);
  }
  if (el.setLoopRange) {
    const hasRange = Number(transport.loop_end_beats || 0) > Number(transport.loop_start_beats || 0);
    el.setLoopRange.classList.toggle("active", Boolean(transport.loop && hasRange));
    el.setLoopRange.textContent = hasRange
      ? `${formatBeat(transport.loop_start_beats)}–${formatBeat(transport.loop_end_beats)}`
      : t("loopRange");
  }
}

async function refreshTransportPosition() {
  if (transportPollInFlight || document.hidden || !state.service?.invoke || !state.project.transport?.playing) return;
  transportPollInFlight = true;
  const project = state.project, transport = project.transport;
  try {
    const playback = await state.service.transportState();
    if (project !== state.project || transport !== project.transport ||
        playback.project_id !== project.project_id || playback.edit_epoch !== project.editing?.edit_epoch) return;
    state.project.transport = playback.transport;
    state.playheadBeat = Number(playback.beat);
    if(playback.revision!==state.project.revision) scheduleProjectRefresh();
    const interruptions = Number(playback.audio_interruption || 0);
    if (interruptions !== observedAudioInterruption && !playback.transport.playing)
      statusCenter.info("音频设备已中断，走带已停止");
    observedAudioInterruption = interruptions;
    renderTransport();
  } catch (error) {
    console.warn("Transport refresh failed", error);
  } finally {
    transportPollInFlight = false;
  }
}

async function runTransportAction(action) {
  if (state.project.project_id === "empty") return;
  const type = action === "panic" ? "transport.panic" : "transport.set_state";
  await executeProjectCommand(type, () => transportIntent(action,state.project)?.[1] ?? {}, { quiet:true });
}

async function setLoopFromSelection() {
  if (state.project.project_id === "empty") return;
  const range = state.selection?.range || {};
  let start = Number(range.start_beats || 0);
  let end = Number(range.end_beats || 0);
  if (end <= start) {
    const clip = selectedProjectClips()[0];
    if (clip) {
      start = Number(clip.start_beats || 0);
      end = start + Number(clip.duration_beats || 0);
    }
  }
  if (end <= start) {
    statusCenter.info("先在时间线上拖出范围，或选择一个片段");
    return;
  }
  await executeProjectCommand("transport.set_state", {
    loop: true,
    loop_start_beats: start,
    loop_end_beats: end,
  }, { quiet: true });
  statusCenter.success(`循环区间：${formatBeat(start)} – ${formatBeat(end)}`);
}

function renderInspectorRack() { auxiliaryViews.renderInspectorRack(); }
function renderGlobalTracks() { auxiliaryViews.renderGlobalTracks(); }
function renderTrackList() { auxiliaryViews.renderTrackList(); }

function instrumentRole(instrument) {
  if (instrument.includes("drum")) return "drums";
  if (instrument.includes("bass")) return "bass";
  if (instrument.includes("guitar")) return "guitar";
  if (instrument.includes("pad")) return "pad";
  if (instrument.includes("lead")) return "lead";
  return "harmony";
}

function trackControlButton(trackId, control, label, title = control) {
  const active = routeControlValue(trackId, control) ? " active" : "";
  return `<button class="track-control${active}" data-control="${control}" title="${escapeHtml(title)}">${label}</button>`;
}

async function toggleTrackControl(trackId, control) {
  if (control === "record")
    return executeProjectCommand("transport.set_state", () => {
      const payload = transportIntent("recording",state.project,trackId)[1];
      if (payload.recording) payload.monitor_input = recordMonitorEnabled();
      return payload;
    }, {quiet:true});
  const key = control;
  await executeProjectCommand("routes.set_state", () => {
    const track = state.project.tracks.find(item => item.track_id === trackId);
    if (!track) throw new Error("轨道已不存在");
    return { track_id: trackId, state: { [key]: !track[key] } };
  }, { quiet: true });
}

async function updateRouteState(trackId, patch) {
  if (state.project.project_id !== "empty") {
    await executeProjectCommand(
      "routes.set_state",
      {
        track_id: trackId,
        state: patch,
      },
      { quiet: true },
    );
    return;
  }
  const controls = state.trackControls[trackId] || {};
  state.trackControls[trackId] = { ...controls, ...patch };
  render();
}

function routeControlValue(trackId, control) {
  const local = state.trackControls[trackId] || {};
  if (control in local) return Boolean(local[control]);
  const track = state.project.tracks.find((item) => item.track_id === trackId);
  if (!track) return false;
  return Boolean(track[control]);
}

function routeSummary(track) {
  const noteCount = track.note_count ?? clipNoteCount(track.track_id);
  const output = track.output || "主输出";
  return `${roleLabel(track.role)} / ${noteCount} 个事件 / ${output}`;
}

function roleLabel(role) {
  return {
    lead: "主旋律",
    harmony: "和声",
    guitar: "吉他",
    bass: "贝斯",
    drums: "鼓组",
    pad: "氛围",
    midi: "MIDI",
  }[role] || role || "MIDI";
}

function transportPositionBeats() {
  if (Number.isFinite(state.playheadBeat)) return state.playheadBeat;
  if (Number.isFinite(state.project.transport?.position_beats)) return state.project.transport.position_beats;
  return projectTimeline(state.project).beatAtPosition(state.project.transport?.position || "001.1.1");
}

function currentBeatsPerBar(beat = transportPositionBeats()) {
  return projectTimeline(state.project).meterAt(beat).bar;
}
function renderControllerLanes() { auxiliaryViews.renderControllerLanes(); }
function renderRouteProperties() { auxiliaryViews.renderRouteProperties(); }
function renderSelectionDetails() { auxiliaryViews.renderSelectionDetails(); }
function renderEventList() { auxiliaryViews.renderEventList(); }

function renderMessages() {
  if (!el.messages) return;
  el.messages.replaceChildren(
    ...state.messages.map((message) => {
      const item = document.createElement("article");
      item.className = `message ${message.role}`;
      item.textContent = message.text;
      return item;
    }),
  );
  el.messages.scrollTop = el.messages.scrollHeight;
}

function projectNotes() {
  const trackIndexes = new Map(state.project.tracks.map((track, index) => [track.track_id, index]));
  return state.project.clips.flatMap((clip) =>
    (clip.notes || []).map((note) => ({
      ...note,
      track_id: clip.track_id,
      clip_id: clip.clip_id,
      trackIndex: trackIndexes.get(clip.track_id) ?? 0,
    })),
  );
}

function emptyProject() {
  return {
    schema: "reidom-project/v1",
    project_id: "empty",
    name: "Untitled MIDI",
    revision: 0,
    tempo_map: [{ start_beats: 0, bpm: 120 }],
    time_signatures: [{ start_beats: 0, numerator: 4, denominator: 4 }],
    key_signature: "unknown",
    tracks: [],
    clips: [],
    sections: [],
    chords: [],
    markers: [],
    selection: {},
    undo_stack: [],
    redo_stack: [],
    source_files: [],
  };
}

function emptySelection() {
  return {
    schema: "reidom-midi-selection/v1",
    selection_id: "empty",
    project_id: "empty",
    revision: 0,
    source: { engine: "juce" },
    range: { start_beats: 0, end_beats: 0 },
    tempo: 120,
    time_signature: { numerator: 4, denominator: 4 },
    tracks: [],
    selected_track_ids: [],
    selected_note_ids: [],
    selected_clip_ids: [],
  };
}

function countNotes(selection) {
  return selection.tracks.reduce((total, track) => total + track.notes.length, 0);
}

function clipNoteCount(trackId) {
  return state.project.clips
    .filter((clip) => clip.track_id === trackId)
    .reduce((total, clip) => total + clip.notes.length, 0);
}

function currentTempo() {
  return state.project.tempo_map?.[0]?.bpm || state.selection.tempo || 120;
}

function currentTimeSignature() {
  const signature = projectTimeline(state.project).meterAt(transportPositionBeats());
  return `${signature.numerator || 4}/${signature.denominator || 4}`;
}

function currentTrack() {
  return state.project.tracks.find((track) => track.track_id === state.activeTrackId) || null;
}

function editorClip() {
  return pinnedClip(state.project, state.editorClipId);
}

function editorSelectedNotes(clip = editorClip()) {
  const ids = new Set(selectedNoteIds());
  return ids.size ? (clip?.notes || []).filter(note => ids.has(note.note_id)) : [];
}

function editorSelectedNoteIds() {
  return editorSelectedNotes().map(note => note.note_id);
}

function noteEditContext() {
  return {
    projectId: state.project.project_id, epoch: state.project.editing?.edit_epoch, revision: state.project.revision,
    manual: canEdit() && state.editorOpen, clip: editorClip(), ids: editorSelectedNoteIds(),
    keySignature: state.project.key_signature,
  };
}

function selectedNoteIds() {
  return state.selection.selected_note_ids || [];
}

function selectedTrackIds() {
  return state.selection.selected_track_ids || [];
}

function selectedClipIds() {
  return state.selection.selected_clip_ids || [];
}

function selectedProjectClips() {
  const selected = new Set(selectedClipIds());
  const trackNames = new Map(state.project.tracks.map((track) => [track.track_id, track.name || track.track_id]));
  return state.project.clips
    .filter((clip) => selected.has(clip.clip_id))
    .map((clip) => ({ ...clip, trackName: trackNames.get(clip.track_id) || clip.track_id }));
}

function selectedVelocityDelta(delta) {
  const selected = new Set(selectedNoteIds());
  const notes = projectNotes().filter((note) => selected.has(note.note_id));
  const average = notes.length
    ? notes.reduce((total, note) => total + Number(note.velocity || 96), 0) / notes.length
    : 96;
  return clamp(Math.round(average + delta), 1, 127);
}

function projectEndBeat() {
  // A temporary range can extend into silence; clearing it must not change the roll scale.
  return Math.max(
    0,
    ...state.project.clips.map((clip) => clip.start_beats + clip.duration_beats),
    ...(state.project.sections || []).map(section=>section.start_beats+section.duration_beats),
  );
}

function rollGridStep() {
  return Number(el.rollGrid.value || el.gridSelect.value || 0.25);
}

function gridLabel() {
  return noteGridOptions.find(([step])=>step===Number(el.gridSelect.value))?.[1] || "1/16";
}

function formatBeat(value) {
  return Number(value).toFixed(2).replace(/\.?0+$/, "");
}

function snapBeat(value, grid = Number(el.gridSelect.value || 0.25)) {
  return Math.round(value / grid) * grid;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

// ProjectIO writes these four legacy swatches. Adapt for paper without
// replacing custom colours or rewriting project data.
const trackPalette = ["#277c70", "#326fae", "#a65b25", "#805bac", "#b0526a", "#507b3c"];
const legacySwatches = ["#b8f547", "#45c6ef", "#ffae43", "#d58cff"];
function trackColor(index) {
  const saved = state.project.tracks[index]?.color;
  const legacy = legacySwatches.indexOf(saved?.toLowerCase());
  return legacy >= 0 ? trackPalette[legacy] : saved || trackPalette[index % trackPalette.length];
}

function noteName(pitch) {
  return ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][
    pitch % 12
  ] + Math.floor(pitch / 12 - 1);
}

function roundRect(context, x, y, width, height, radius) {
  const safeWidth = Math.max(0, Number.isFinite(width) ? width : 0);
  const safeHeight = Math.max(0, Number.isFinite(height) ? height : 0);
  const r = Math.max(0, Math.min(Math.abs(radius), safeWidth / 2, safeHeight / 2));
  context.beginPath();
  if (safeWidth === 0 || safeHeight === 0) return;
  context.moveTo(x + r, y);
  context.arcTo(x + safeWidth, y, x + safeWidth, y + safeHeight, r);
  context.arcTo(x + safeWidth, y + safeHeight, x, y + safeHeight, r);
  context.arcTo(x, y + safeHeight, x, y, r);
  context.arcTo(x, y, x + safeWidth, y, r);
  context.closePath();
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char];
  });
}

function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
