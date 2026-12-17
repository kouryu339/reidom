const projectKeys = { s: "save", o: "open", n: "newProject", y: "redo", k: "commands" };
const clipboardKeys = { c: "copy", x: "cut", v: "paste" };

export function resolveEditorShortcut(event, surface, manual) {
  const key = event.key.toLowerCase();
  const leading = key === "arrowleft" || key === "arrowright";
  const editableSurface = surface === "notes" || surface === "arrangement";
  if (key === "f1" && !event.altKey && !event.ctrlKey && !event.metaKey) return { action:"help" };
  if (event.altKey) {
    return leading && !event.ctrlKey && !event.metaKey
      ? { action: "marker", value: key === "arrowright" ? 1 : -1 } : null;
  }
  if (event.ctrlKey || event.metaKey) {
    if (surface==="score" && (key==="z"||key==="y")) return null;
    if (key === "z") return { action: event.shiftKey ? "redo" : "undo" };
    if (Object.hasOwn(projectKeys, key)) return { action: projectKeys[key] };
    if (!editableSurface) return null;
    if (key === "a") return { action: "selectAll", surface };
    if (!manual) return null;
    if (Object.hasOwn(clipboardKeys, key)) return { action: "clipboard", surface, value: clipboardKeys[key] };
    return key === "d" ? { action: "edit", surface, value: "duplicate" } : null;
  }
  if (event.code === "Space") return { action: event.shiftKey ? "panic" : "play" };
  if (key === "home") return { action: "rewind" };
  if (key === "escape") return { action: "cancel" };
  if (!editableSurface || !manual) return null;
  if (surface === "arrangement" && key === "l") return { action: "loop" };
  const operation = {
    delete: "delete", backspace: "delete",
    arrowleft: "nudge-left", arrowright: "nudge-right",
    ...(surface === "notes" ? {
      q: "quantize",
      arrowup: event.shiftKey ? "transpose-up" : "transpose-semitone-up",
      arrowdown: event.shiftKey ? "transpose-down" : "transpose-semitone-down",
    } : { s: "split" }),
  };
  return Object.hasOwn(operation, key) ? { action: "edit", surface, value: operation[key] } : null;
}

export function createEditorShortcuts({ editorOpen, manual, actions }) {
  let surface = "arrangement";
  function observeSurface(event) {
    const editor = event.target.closest?.("[data-edit-surface]");
    if (editor) surface = editor.dataset.editSurface;
  }
  function bind() {
    const textTarget = event => event.composedPath().some(n=>n?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(n?.tagName));
    for (const operation of ["copy","cut","paste"]) window.addEventListener(operation,event=>{
      if (!event.clipboardData || event.defaultPrevented || textTarget(event) || document.querySelector("dialog[open]") ||
          (!manual() && operation!=="copy")) return;
      if (operation !== "paste" && !window.getSelection()?.isCollapsed) return;
      const scope=surface==="notes" && !editorOpen() ? "arrangement" : surface;
      if (scope!=="notes" && scope!=="arrangement") return;
      event.preventDefault();
      void actions.clipboard(operation,scope,event.clipboardData);
    });
    document.addEventListener("pointerdown", observeSurface, true);
    document.addEventListener("focusin", observeSurface);
    window.addEventListener("keydown", event => {
      if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open], .arrangement-context-menu")) return;
      const path = event.composedPath();
      if (path.some(node => node?.matches?.("dialog[open]"))) return;
      if (path.some(node => node?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(node?.tagName))) return;
      if (event.code === "Space" && !event.shiftKey && path.some(node => /^(BUTTON|SUMMARY|A)$/.test(node?.tagName))) return;
      const scope = (surface === "notes" || surface === "steps") && !editorOpen() ? "arrangement" : surface;
      const shortcut = resolveEditorShortcut(event, scope, manual());
      if (!shortcut) return;
      if (shortcut.action==="clipboard") return; // The trusted clipboard event carries the OS payload.
      event.preventDefault();
      void actions[shortcut.action](shortcut.value, shortcut.surface);
    });
  }
  return { bind, setSurface: next => { surface = next; } };
}
