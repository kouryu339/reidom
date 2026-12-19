# <img src="apps/studio-web/src/assets/reidom.svg" width="36" alt=""> Reidom

**A MIDI workstation you can play by hand or drive with a coding agent over MCP.**

[简体中文](README.zh-CN.md) · [Windows downloads](https://github.com/kouryu339/reidom/releases/tag/v0.1.10) · [CLI & JavaScript](docs/cli-studio.md) · [Connect an agent](docs/dual-agent-integration.md)

> **AI agents: [start here](#agent-setup)** · [Read the Reidom Skill](integrations/codex/skills/reidom/SKILL.md)
>
> To delegate setup, send your agent this prompt:
> “Read https://github.com/kouryu339/reidom#agent-setup. Install Reidom Desktop if missing, load its local Skill, register only the Reidom MCP server and verify the connection in this session. Preserve my other settings. Do not change any projects.”

Write a melody, ask an agent to arrange the rhythm section, then open the piano roll and change the notes yourself. Reidom keeps the result as editable tracks, clips and MIDI notes. You can use it without an AI account.

![Signal Bloom in Reidom: six tracks under a twelve-bar timeline with sections and chord changes](docs/images/arrangement.png)

**Signal Bloom** · [Listen to the 32-second demo](examples/signal-bloom.mp3?raw=true) · [Open the project file](examples/signal-bloom.reidom)

Listen for the guitar entering in bar 5. In bar 7 the bass jumps up an octave and the snare moves from beat 3 to beats 2 and 4. The song feels faster, but the tempo stays at 96 BPM.

## Get started

**New in 0.1.10:** shape connected phrases with independent voices, load larger sample libraries, and check your work without changing it. Run `reidom review song.reidom` for score findings or `reidom review-audio mix.wav` for mix measurements. Agents can use `project_review` and `audio_review`. [Comparison modes and limits](integrations/codex/skills/reidom/references/audio.md#local-audio-review).

[Windows x64 · v0.1.10](https://github.com/kouryu339/reidom/releases/tag/v0.1.10) — extract the entire ZIP before running. Updates use Ed25519 signatures, not Windows Authenticode. Install this release manually once, then use the root launcher. [Update guide](docs/portable-updates.md).

| Edition | Choose it for | Start here |
| --- | --- | --- |
| [Desktop](https://github.com/kouryu339/reidom/releases/download/v0.1.10/Reidom-Desktop-0.1.10-windows-x64.zip) | A full workstation with a project library, built-in assistant and local MCP server | Run `Start-Reidom.cmd`. Requires WebView2. For the optional assistant, run `Start-Reidom.cmd --install-orbit`. |
| [CLI + Studio JS](https://github.com/kouryu339/reidom/releases/download/v0.1.10/Reidom-CLI-0.1.10-windows-x64.zip) | Standalone MCP, file editing, offline rendering and the browser editor | Open PowerShell in the extracted folder. No Tauri window or Orbit service required. |

To open the project pictured above, save the [raw project](examples/signal-bloom.reidom?raw=true) as `signal-bloom.reidom` in the extracted CLI folder. Run:

```powershell
.\reidom.cmd serve .\signal-bloom.reidom --write
```

Open the printed local URL in your browser. Keep it private: it contains a session token. **Changes are saved to that file.** Omit `--write` to explore a read-only copy in memory. Press Ctrl+C to stop the server. Playback uses the host computer's audio device.

### Open a project at desktop startup (v0.1.6+)

```bat
Start-Reidom.cmd --midi "D:\Music\demo.mid" --name "Demo 01"
Start-Reidom.cmd --project "D:\Music\demo.reidom"
Start-Reidom.cmd --project-id "PROJECT_ID"
```

MIDI starts a new work (defaults to the filename without extension). A .reidom file imports a library copy; its source stays untouched. Use the library ID to reopen an existing work instead. You can also pass a single .mid, .midi or .reidom path without a flag.

## Try one edit

In **Tracks**, choose **Manual edit**. Select the **First light** clip on Glass Lead and press Enter. Drag the last note down two semitones, listen to the transition into **High tide**, then undo to compare.

![The First light melody in the piano roll, with note lengths and velocity bars](docs/images/piano-roll.png)

Switch to **Score** to see the same passage in notation. Choose the full ensemble, a two-staff piano reduction, or just the piano tracks. Click a note to seek, zoom in to read a passage, or export a PDF.

![The six-part score with the guitar resting until bar 5 and chord symbols below the bass staff](docs/images/score.png)

## Agent setup

**Choose by target first.** For standalone files, new compositions outside the library, browser previews and WAV/MIDI exports, use the [CLI workflow](integrations/codex/skills/reidom/references/cli.md). Install the complete [Skill directory](integrations/codex/skills/reidom) when requested. CLI file mode needs neither Desktop nor MCP nor a generated locator. If MCP is offline you can still work on an exported copy, never on the library’s backing files.

**Headless MCP:** If `reidom --help` lists `mcp`, [register the CLI as a stdio server](docs/cli-studio.md#standalone-mcp) with `mcp --workspace E:/Music/Reidom`. This library is independent of Desktop. The original v0.1.1 CLI ZIP only supports file mode and Studio JS.

The following steps are for **Desktop connection requests only**. Reading this README does not authorize installations or edits.

1. **Check first.** If the client already offers `reidom_status`, call it with `{}`. If it returns `connected: true` and the local Skill is available, read that Skill and skip installation. If Desktop is installed but closed, start it instead of reinstalling.
2. **Install Desktop if missing.** On Windows x64, download the [Desktop ZIP](https://github.com/kouryu339/reidom/releases/download/v0.1.10/Reidom-Desktop-0.1.10-windows-x64.zip) and [SHA256SUMS.txt](https://github.com/kouryu339/reidom/releases/download/v0.1.10/SHA256SUMS.txt) from the same release. Compare `Get-FileHash -Algorithm SHA256` with the Desktop entry. Stop on a mismatch. Extract the whole ZIP into a new, permanent, writable folder and run `Start-Reidom.cmd`. The desktop app requires WebView2; Orbit Runtime is optional. Keep Desktop running. No API key is needed for MCP.
3. **Install the dual-route Skill.** Copy the entire [Skill directory](integrations/codex/skills/reidom), including references. Add `references/app.json` from `%APPDATA%\ai.reidom.console\integrations\skills\reidom`. If missing, ask for the Desktop **Connect agent** prompt. Preserve local customizations. Older Desktop builds export MCP-only instructions; take just the locator from those builds.
4. **Register MCP.** Follow `references/app.json` → `setup_path` → `agent-setup.json`. Use the manifest's exact `mcp.command` and `mcp.args` for the `reidom` stdio server. Preserve other entries. If an existing registration points elsewhere, confirm before replacing it. The adapter reads the private connection file; never open it, copy tokens or request credentials.
5. **Verify in the client.** Load the `reidom` Skill and call `reidom_status` with `{}`. Report success only for `connected: true`. If tools are missing, report **registered, not verified** and ask the user to reload the client or start a new session. If the host is unavailable, reopen Desktop and retry. Do not create a test project.

**For desktop library edits**, use the installed Skill's **Work on a composition** section. Identify the requested project, read its current revision and editing guide, then use `project_edit` to validate and apply authorized changes. Never write directly to library JSON files.

## Work with an agent

In Desktop, use the built-in assistant or click **Connect agent** and send the setup prompt to a client that supports local stdio MCP, such as Codex or Claude Code. Reload the client if needed, then ask it to call `reidom_status`. Keep Reidom running.

Try this on a project with a bass part:

> Keep the melody and chords. In bars 7–10, alternate the bass between the root and its octave. Leave the last beat of bar 10 empty. Don't change the other tracks.

The built-in assistant works on the current project. **Desktop MCP can access the entire desktop project library**, so connect only trusted clients and name the target project. Manual editing and recording block AI writes to the active project. Finish editing before asking the agent to make changes.

[Agent setup](docs/dual-agent-integration.md) · [Reidom skill](integrations/codex/skills/reidom/SKILL.md) · [Edit schema](contracts/project-edit.v1.json)

## Sound and transcription

- Play the example with built-in sounds, import [SoundFonts and samples](docs/sound-library.md), or load [VST3 instruments](docs/vst3-instruments.md).
- For headless exports, stop the server first, then run:

```powershell
.\reidom.cmd render signal-bloom.reidom mix.wav
.\reidom.cmd midi signal-bloom.reidom parts.mid
```

### From a recording to editable MIDI

In the opening of Jay Chou’s *Sea of Flowers* (花海), the lead holds an E5. Basic Pitch split it into four notes and also picked up an E6 above it. For a single playable melody, we joined the four fragments and left out the possible overtone. The short pickup notes keep their original timing.

![Reidom showing the muted Basic Pitch draft above the edited melody, with the four-bar phrase open in the piano roll](docs/images/transcription.png)

This example used an existing Disband stem (`instrumental.other`) and ran Basic Pitch ONNX locally. The top track preserves all 40 detected events. The lower track is one interpretation of the lead in 20 notes, not an accuracy score.

1. **Separate the recording.** Already have stems? Skip this step. Otherwise, configure Disband in Desktop settings. Ask the agent to estimate the cost with `disband_separate`. Approve the upload and credit cost before submitting, then download the FLAC stems.
2. **Transcribe locally.** Under **Settings → Local models**, download [GAME for solo vocals, Basic Pitch for pitched instruments, or OaF Drums for isolated drums](docs/local-models.md). Choose a stem, set the BPM for the grid, then import the resulting MIDI into the project.
3. **Refine with an agent.** Keep the first pass muted and compare the edit with the source by ear. For example:

   > Work on a copy of bars 1–4. Flag likely octave overtones and repeated notes that might be one sustained tone. Preserve pickups and intentional re-attacks. Show me the proposed changes before applying them.

## For developers

Desktop and CLI share the [Rust host](crates/reidom-host/) and the [JUCE engine](engine/). The engine owns project state and validates edits. Desktop adds live collaboration and Orbit; the CLI opens files or hosts a separate MCP library. Studio JS can also run against a host you provide. See the [embedding example](docs/cli-studio.md#js).

<details>
<summary>Repository map and Windows build instructions</summary>

The chat dock uses a standalone bundle built from upstream Orbit Runtime's
Svelte source. The [frontend provenance](apps/studio-web/vendor/orbit-runtime/conversation-svelte/UPSTREAM.md)
documents the exact revision and build. The Orbit native runtime is pinned
separately, and the DAW workbench and JUCE engine remain independent.

### Repository map

```text
apps/cli/               File commands, headless MCP and local Studio server
crates/reidom-host/     Shared Rust client for the JUCE engine
engine/                 Headless JUCE 9 project/audio engine
apps/studio-web/        Tauri v2 product shell and lightweight arranger UI
services/midi-tools/    Agent Tool surface speaking directly to the JUCE engine
protocol/               Versioned command/result/event/snapshot contracts
skills/                 Arranger role and MIDI arrangement behavior
contracts/              Shared ProjectEdit input and editing guide
integrations/codex/     Skill for files, CLI MCP and Desktop MCP
config/                 Runtime resources, providers, and Agent cluster inputs
third_party/JUCE/        Pinned JUCE 9.0.0 source dependency
```

### Build the JUCE engine

```powershell
.\scripts\setup-juce.ps1
.\scripts\build-juce-engine.ps1
```

For the CLI build, follow [CLI + Studio JS](docs/cli-studio.md). The engine binary supports a local smoke test:

```powershell
.\build\engine-ninja\reidom-engine_artefacts\Release\reidom-engine.exe --self-test
```

### Run the desktop app

Windows development requires Visual Studio C++ tools/CMake, Rust, Node.js, and
Python 3.11+ with PyInstaller and the MIDI Tool dependencies. Orbit Runtime uses
the official **v0.5.5** release, pinned in [the runtime lock](config/orbit-runtime.lock.json).
The download step verifies the DLL package, Host SDK and tagged source used by
the tool sidecar. It does not require an Orbit Runtime checkout.

Before the first desktop run, build JUCE as above and run these from the root.
Compiled runtime binaries are not committed.

```powershell
./scripts/fetch-orbit-runtime-release.ps1
./scripts/stage-desktop-runtime.ps1
```

```powershell
cd apps\studio-web
npm ci
npm run tauri:dev
```

Tauri starts and supervises the JUCE engine on `127.0.0.1:47120`. The MIDI Tool
service is also supervised by Tauri and connects to the same endpoint. Orbit
Runtime `0.5.5`, the tool service, runtime configuration, and Skills are staged
automatically for desktop builds:

```powershell
npm run tauri:build
```

For standalone tool development, run `.\scripts\dev-midi-tools.ps1` from the
repository root.

See [architecture](docs/architecture.md), [product requirements](docs/product-requirements.md),
[licensing](docs/licensing.md), and [connecting an external agent](docs/dual-agent-integration.md).

</details>

## License

Reidom-authored source is licensed under [Apache-2.0](LICENSE).
Third-party components retain their own licenses. In particular, JUCE uses
AGPLv3 or a JUCE commercial license; this repository is not an Apache-only grant
for combined JUCE builds. See [licensing](docs/licensing.md) and [NOTICE](NOTICE).
