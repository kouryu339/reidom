// The engine queue also checks project and mode. This check pins the specific
// panel target so an old edit cannot apply after the user opens another track.
export function createTrackMixSession({ getTarget, canEdit, execute }) {
  return {
    submit(type, makePayload, options) {
      const target = getTarget();
      if (!target || !canEdit()) return;
      return execute(type, () => {
        const current = getTarget();
        if (!current || current.key !== target.key || current.track.track_id !== target.track.track_id || !canEdit()) {
          throw new Error("轨道设置已切换，请重新操作");
        }
        return { track_id: current.track.track_id, ...makePayload(current.track) };
      }, options);
    },
  };
}
