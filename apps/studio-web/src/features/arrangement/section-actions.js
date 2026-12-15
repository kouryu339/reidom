export function sectionAtBeat(sections, beat) {
  return sections?.find(section => section.start_beats <= beat &&
    beat < section.start_beats + section.duration_beats) ?? null;
}

export async function appendSection({ getProject, execute, reveal, notify }, sectionId, copies) {
  const origin = getProject();
  const section = origin.sections?.find(item => item.id === sectionId);
  if (!section || origin.editing?.mode !== "manual") return false;
  const applied = await execute("song.duplicate_section", () => {
    const current = getProject();
    if (current.project_id !== origin.project_id || current.revision !== origin.revision ||
        current.editing?.edit_epoch !== origin.editing?.edit_epoch)
      throw new Error("作品已变化，请重新选择段落");
    return {section_id:sectionId,copies};
  },{quiet:true});
  if (!applied) return false;
  const current = getProject();
  if (current.project_id === origin.project_id && current.editing?.edit_epoch === origin.editing?.edit_epoch) {
    const destination = current.selection?.range?.start_beats;
    if (Number.isFinite(destination)) reveal(destination);
    notify(`「${section.name}」已追加 ${copies} 遍`);
  }
  return true;
}
