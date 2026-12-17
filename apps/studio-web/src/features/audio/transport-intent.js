export function transportIntent(action, project, trackId) {
  const transport = project.transport ?? {};
  if (action === "panic") return ["transport.panic", {}];
  if (action === "rewind") return ["transport.set_state", { position:"001.1.1", playing:false, recording:false }];
  if (action === "play") return ["transport.set_state", { playing:!transport.playing && !transport.recording, recording:false }];
  if (action === "recording") {
    if (!trackId || !project.tracks.some(track => track.track_id === trackId))
      throw new Error("请选择录制轨道");
    if (transport.recording && transport.record_track_id === trackId)
      return ["transport.set_state", { recording:false, playing:false }];
    return ["transport.set_state", { recording:true, playing:true, record_track_id:trackId }];
  }
  if (action === "loop" || action === "metronome")
    return ["transport.set_state", { [action]:!transport[action] }];
  return null;
}
