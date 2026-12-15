export function createClipNoteCommit({ getContext, execute }) {
  const source = getContext();
  return (edits, additions) => execute("notes.batch_update", () => {
    const next = getContext();
    if (!next.manual || !source.manual || next.projectId !== source.projectId ||
        next.epoch !== source.epoch || next.revision !== source.revision ||
        next.clip?.clip_id !== source.clip?.clip_id) {
      throw new Error("片段或编辑模式已变化，请关闭窗口后重新编辑");
    }
    return { clip_id: source.clip.clip_id, edits, ...(additions?.length ? {additions} : {}) };
  }, { quiet: true, throwOnError: true });
}
