export function createCommandQueue(getIdentity) {
  let tail = Promise.resolve();
  let pending = 0;
  const identity = () => JSON.stringify(getIdentity());
  return {
    get busy() {
      return pending > 0;
    },
    run(task) {
      const owner = identity();
      pending += 1;
      const result = tail.then(() => {
        if (owner !== identity())
          throw new Error("项目或编辑模式已改变，旧操作已取消");
        return task();
      });
      tail = result
        .catch(() => {})
        .finally(() => {
          pending -= 1;
        });
      return result;
    },
    idle() {
      return tail;
    },
  };
}

export function acceptsSnapshot(current, incoming) {
  return Boolean(
    incoming &&
      current?.project_id === incoming.project_id &&
      Number(incoming.revision) >= Number(current.revision) &&
      Number(incoming.editing?.edit_epoch ?? 0) >=
        Number(current.editing?.edit_epoch ?? 0),
  );
}
