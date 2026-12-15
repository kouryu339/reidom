export function createProjectSaver({ getProject, write, onStatus }) {
  let tail = Promise.resolve();
  let latest = null;

  function save({ saveLibrary = true } = {}) {
    const { project_id: id, revision } = getProject();
    if (id === "empty") return Promise.resolve();
    if (latest?.id === id && latest.revision === revision && (!saveLibrary || latest.saveLibrary))
      return latest.result;

    const current = () => getProject().project_id === id && getProject().revision === revision;
    const result = tail.then(async () => {
      if (getProject().project_id !== id) throw new Error("Project changed before saving");
      if (current()) onStatus("saving");
      try {
        await write({ saveLibrary });
        if (current()) onStatus("saved");
      } catch (error) {
        if (current()) onStatus("saveError");
        throw error;
      }
    });
    const request = { id, revision, saveLibrary, result };
    latest = request;
    tail = result.catch(() => {}).finally(() => { if (latest === request) latest = null; });
    return result;
  }

  return { save, idle: () => tail };
}
