export function reconcileDetailTargets(project, state, changedProject) {
  const hasClip = id => !changedProject && project.clips.some(clip => clip.clip_id === id);
  const hasTrack = id => !changedProject && project.tracks.some(track => track.track_id === id);
  const editorClipId = hasClip(state.editorClipId) ? state.editorClipId : null;
  const inspectorClipId = hasClip(state.inspectorClipId) ? state.inspectorClipId : null;
  const effectsTrackId = hasTrack(state.effectsTrackId) ? state.effectsTrackId : null;
  const valid = {
    editor:editorClipId, clip:inspectorClipId, effects:effectsTrackId,
  };
  const detailPanel = Object.hasOwn(valid,state.detailPanel) && valid[state.detailPanel] ? state.detailPanel : null;
  return { editorClipId, inspectorClipId, effectsTrackId, detailPanel, editorOpen:detailPanel === "editor" };
}

export function pinnedClip(project, id) {
  return project.clips.find(clip=>clip.clip_id === id) || null;
}
