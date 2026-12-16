# CLI + Studio JS

Desktop and CLI share the JUCE process client and Studio request mapping in `crates/reidom-host`. JUCE validates edits and owns the active project. CLI opens an explicit file, not the desktop library. No Tauri, Orbit or desktop MCP supervisor is started. Use an exported copy, not the live desktop library's backing files.

## Version checks

Run `reidom --version` offline or `reidom check-update` for a live GitHub check. Neither needs a project or starts the engine. The latter prints JSON with `current`, `latest`, `update_available`, `prerelease`, `release_url` and `checked_at` (Unix seconds). Exit code 0 means the check succeeded; read the boolean to decide whether to notify. On error the process exits nonzero. No package is downloaded.

Desktop uses the same comparison under **Settings → General**. Startup checks reuse a successful result for 24 hours; manual checks bypass it. Both prefer the latest stable release. If GitHub has no stable release, a published preview may be reported explicitly as a pre-release. The CLI never checks in the background.

Versioned Windows x64 packages support [signed portable updates](portable-updates.md). Run `reidom.cmd update` to confirm a stable upgrade, `reidom.cmd update --yes` for an explicitly authorized unattended run, or `reidom.cmd update --rollback` to switch back. Use the root launcher again to activate it. Desktop offers a separate opt-in automatic download switch under General; quit normally and reopen via Start-Reidom.cmd. Preview releases are notification-only.

## Windows (Rust 1.90+, Node and desktop JUCE prerequisites)

From the repository root after installing frontend dependencies:

```powershell
./scripts/build-juce-engine.ps1
npm --prefix apps/studio-web run build
cargo build --locked --release --manifest-path apps/cli/Cargo.toml
$cli = './apps/cli/target/release/reidom.exe'
& $cli create song.reidom "First song" 96
& $cli serve song.reidom --write
```

Open the printed loopback URL. Keep the URL private; the fragment contains a session credential. Ctrl+C stops serving. Omit --write for read-only. Add --offline to skip audio/MIDI initialization. Playback runs on the host. Use REIDOM_ENGINE_PATH and REIDOM_WEB_DIR (built dist directory) to relocate the runtime.

```powershell
& $cli demo demo.reidom
& $cli inspect demo.reidom
& $cli snapshot demo.reidom
& $cli apply demo.reidom add.json next.reidom
& $cli midi next.reidom next.mid
& $cli render next.reidom next.wav
& $cli export-web next.reidom preview.html
```

These operations run offline. Output files must be new. The single HTML file contains project data and displays tracks and notes without playback. Example add.json:

```json
{"type":"tracks.add","payload":{"name":"Lead","instrument":"piano","create_clip":true}}
```

apply is a manual edit on a separate file, not the AI document API. Optional project_id and base_revision are checked; omit session-specific edit_epoch between CLI runs.

## JS

Host the built dist files on the embedding page's origin. Give the container a height.

```js
import { createStudio, createViewer } from "/reidom.js";
const studio = createStudio({
  target: document.querySelector("#studio"),
  project: initialSnapshot.ui_snapshot.project,
  onCommand: async command => {
    const result = await host.apply(command); // host validates revision and edit_epoch
    return result.snapshot.ui_snapshot.project;
  },
  onSave: project => host.save(project)
});
const unsubscribe = host.subscribe(snapshot => studio.update(snapshot.ui_snapshot.project));
// On teardown: unsubscribe(); studio.destroy();
```

Omit callbacks for read-only. With onCommand only the editor is manual and persistence belongs to the caller. For more operations provide onRequest(name,args) implementing service.js calls; audio is opt-in. Never forward arbitrary names to native IPC. Remount to switch project. createViewer(target, project) is a separate lightweight overview with update and destroy methods.

## Recovery

serve --write holds a .lock (empty side file may remain after exit). Persistent changes use a same-directory temporary file and a pre-write disk comparison. External writers ignoring the lock are not serialized. If saving fails, export a copy before closing; edits may already exist in memory. Tabs share selection, playhead, undo and editing mode. HTTP POST /api/v1 checks origin and bearer authentication. Versioned long polling triggers snapshot reloads. If the file engine exits, reopen the file; it is not replaced by an empty project.

Run node scripts/test-cli-studio.mjs after a debug CLI build and web build. Set PLAYWRIGHT_MODULE and BROWSER_EXE as needed. The integration test uses temporary projects.
