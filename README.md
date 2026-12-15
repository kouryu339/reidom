# <img src="apps/studio-web/src/assets/reidom.svg" width="36" alt=""> Reidom

**A MIDI workstation you can play by hand or drive with a coding agent over MCP.**

[简体中文](README.zh-CN.md) · [Windows downloads](https://github.com/kouryu339/reidom/releases/tag/v0.1.0) · [CLI & JavaScript](docs/cli-studio.md) · [Connect an agent](docs/dual-agent-integration.md)

Write a melody, ask an agent to arrange the rhythm section, then open the piano roll and change the notes yourself. Reidom keeps the result as editable tracks, clips and MIDI notes. You can use it without an AI account.

![Signal Bloom in Reidom: six tracks under a twelve-bar timeline with sections and chord changes](docs/images/arrangement.png)

**Signal Bloom** · [Listen to the 32-second demo](examples/signal-bloom.mp3?raw=true) · [Open the project file](examples/signal-bloom.reidom)

Listen for the guitar entering in bar 5. In bar 7 the bass jumps up an octave and the snare moves from beat 3 to beats 2 and 4. The song feels faster, but the tempo stays at 96 BPM.

## Get started

[Windows x64 preview · v0.1.0](https://github.com/kouryu339/reidom/releases/tag/v0.1.0) — extract the entire ZIP before running. Both builds are unsigned.

| Edition | Choose it for | Start here |
| --- | --- | --- |
| [Desktop](https://github.com/kouryu339/reidom/releases/download/v0.1.0/Reidom-Desktop-0.1.0-windows-x64.zip) | A full workstation with a project library, built-in assistant and local MCP server | Run `Start-Reidom.cmd`. Requires WebView2. The first launch downloads and verifies Orbit Runtime. See the included README for offline setup. |
| [CLI + Studio JS](https://github.com/kouryu339/reidom/releases/download/v0.1.0/Reidom-CLI-0.1.0-windows-x64.zip) | File-based editing, headless rendering or a browser editor inside your own app | Open PowerShell in the extracted folder. No Tauri window or Orbit service required. |

To open the project pictured above, save the [raw project](examples/signal-bloom.reidom?raw=true) as `signal-bloom.reidom` in the extracted CLI folder. Run:

```powershell
.\reidom.cmd serve .\signal-bloom.reidom --write
```

Open the printed local URL in your browser. Keep it private: it contains a session token. **Changes are saved to that file.** Omit `--write` to explore a read-only copy in memory. Press Ctrl+C to stop the server. Playback uses the host computer's audio device.

## Try one edit

In **Tracks**, choose **Manual edit**. Select the **First light** clip on Glass Lead and press Enter. Drag the last note down two semitones, listen to the transition into **High tide**, then undo to compare.

![The First light melody in the piano roll, with note lengths and velocity bars](docs/images/piano-roll.png)

Switch to **Score** to see the same passage in notation. Choose the full ensemble, a two-staff piano reduction, or just the piano tracks. Click a note to seek, zoom in to read a passage, or export a PDF.

![The six-part score with the guitar resting until bar 5 and chord symbols below the bass staff](docs/images/score.png)

## Work with an agent

In Desktop, use the built-in assistant or click **Connect agent** and send the setup prompt to a client that supports local stdio MCP, such as Codex or Claude Code. Reload the client if needed, then ask it to call `reidom_status`. Keep Reidom running.

Try this on a project with a bass part:

> Keep the melody and chords. In bars 7–10, alternate the bass between the root and its octave. Leave the last beat of bar 10 empty. Don't change the other tracks.

The built-in assistant works on the current project. **Local MCP can access the entire desktop project library**, so connect only trusted clients and name the target project. Manual editing and recording block AI writes to the active project. Finish editing before asking the agent to make changes.

[Agent setup](docs/dual-agent-integration.md) · [Reidom skill](integrations/codex/skills/reidom/SKILL.md) · [Edit schema](contracts/project-edit.v1.json)

## Sound and transcription

- Play the example with built-in sounds, import [SoundFonts and samples](docs/sound-library.md), or load [VST3 instruments](docs/vst3-instruments.md).
- In Desktop, download [local transcription models](docs/local-models.md) when needed. Use GAME for an isolated vocal or Basic Pitch for a pitched instrument stem. Check the resulting MIDI in the piano roll.
- For headless exports, stop the server first, then run:

```powershell
.\reidom.cmd render signal-bloom.reidom mix.wav
.\reidom.cmd midi signal-bloom.reidom parts.mid
```

## For developers

Desktop and CLI share the [Rust host](crates/reidom-host/) and the [JUCE engine](engine/). The engine owns project state and validates edits. Desktop adds the project library and Orbit services; the CLI opens an explicit file. Studio JS can also run against a host you provide. See the [embedding example](docs/cli-studio.md#js).

<details>
<summary>Repository map and Windows build instructions</summary>

The chat dock uses a standalone bundle built from upstream Orbit Runtime's
Svelte source. The [frontend provenance](apps/studio-web/vendor/orbit-runtime/conversation-svelte/UPSTREAM.md)
documents the exact revision and build. The Orbit native runtime is pinned
separately, and the DAW workbench and JUCE engine remain independent.

### Repository map

```text
apps/cli/               File-based CLI and local Studio server
crates/reidom-host/     Shared Rust client for the JUCE engine
engine/                 Headless JUCE 9 project/audio engine
apps/studio-web/        Tauri v2 product shell and lightweight arranger UI
services/midi-tools/    Agent Tool surface speaking directly to the JUCE engine
protocol/               Versioned command/result/event/snapshot contracts
skills/                 Arranger role and MIDI arrangement behavior
contracts/              Shared ProjectEdit input and editing guide
integrations/codex/     Skill for connecting to a live Reidom project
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
