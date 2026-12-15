# Reidom

Reidom is a lightweight AI-native MIDI arranging application with two entry points:
Tauri Desktop and [headless CLI + embeddable Studio JS](docs/cli-studio.md).

```text
Tauri UI, CLI / Studio JS, or Agent Tool
        |
        | reidom-command/v2
        v
JUCE Engine (authoritative project owner)
        |
        +-- audio/MIDI devices and transport
        +-- project, tracks, clips, notes, plugins
        +-- command log, undo, redo, import, export
        +-- one committed revision
                    |
                    +-- UI snapshot
                    +-- AI snapshot
```

The chat dock uses a standalone bundle built from upstream Orbit Runtime's
Svelte source. The [frontend provenance](apps/studio-web/vendor/orbit-runtime/conversation-svelte/UPSTREAM.md)
documents the exact revision and build. The Orbit native runtime is pinned
separately, and the DAW workbench and JUCE engine remain independent.

There is no Ardour compatibility path. Manual editing and AI editing use the
same command dispatcher, and both snapshots are published from the same JUCE
project revision.

## Repository map

```text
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

## Build the JUCE engine

```powershell
.\scripts\setup-juce.ps1
.\scripts\build-juce-engine.ps1
```

The engine binary supports a local smoke test:

```powershell
.\build\engine-ninja\reidom-engine_artefacts\Release\reidom-engine.exe --self-test
```

## Run the desktop app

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
npm install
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

## License

Reidom-authored source is licensed under [Apache-2.0](LICENSE).
Third-party components retain their own licenses. In particular, JUCE uses
AGPLv3 or a JUCE commercial license; this repository is not an Apache-only grant
for combined JUCE builds. See [licensing](docs/licensing.md) and [NOTICE](NOTICE).
