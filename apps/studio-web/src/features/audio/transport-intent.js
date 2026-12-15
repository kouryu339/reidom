export function transportIntent(action, project) {
  const transport = project.transport ?? {};
  if (action === "panic") return ["transport.panic", {}];
  if (action === "rewind") return ["transport.set_state", { position:"001.1.1", playing:false, recording:false }];
  if (action === "play") return ["transport.set_state", { playing:!transport.playing && !transport.recording, recording:false }];
  if (action === "recording") {
    if (!transport.recording && !project.tracks.some(track => track.arm))
      throw new Error("请先在目标轨道上开启录音预备");
    return ["transport.set_state", { recording:!transport.recording, playing:!transport.recording }];
  }
  if (action === "loop" || action === "metronome")
    return ["transport.set_state", { [action]:!transport[action] }];
  return null;
}
