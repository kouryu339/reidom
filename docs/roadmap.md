# Roadmap

## LYNX-SHARE alignment

Use [the alignment and gap audit](lynx-alignment-gap-audit.md) as the primary
workflow/UI gap checklist. It separates implementation from verification, defines
priorities, module evidence, delivery batches and acceptance songs. Existing
milestone checkmarks below do not mean LYNX parity or current-source UI acceptance.

## Current lightweight DAW delivery

See [creation-foundation.md](creation-foundation.md) for implementation scope,
compatibility and reproducible checks. The historic milestones below describe
broader goals; this first foundation delivery does not complete them all.

- [x] Persist real sections/markers and one song-level signature; expose section
  editing and signature-aware transport/arrangement/piano-roll rulers.
- [x] Correct MIDI velocity/channel/constant timing metadata and preserve channel
  controller messages for round-trip export; explicitly reject unsupported maps.
- [x] Stream offline WAV export with options, progress and cancellation safety.
- [x] Add manual note audition and track/main peak feedback.
- [x] Extend schema-checked JSON editing to structure and existing track effects.
- [x] Add isolated foundation and UI-math regressions; retain document edit tests.
- [ ] Accept native UI workflows, resizing/layout and real device playback by
  hands-on desktop testing.
- [ ] Add richer instruments/sampler and MIDI controller expression playback.
- [x] Implement marker UI, basic master gain/mute and shared block note indexing
  in the source-only [workflow hardening](workflow-hardening.md) follow-up.
- [ ] Verify those source changes in a rebuilt app; add master automation and
  measure dense-project scheduling on real hardware.
- [ ] Add variable tempo/signature maps without altering imported timing.
- [ ] Add external plugin hosting and audio recording as separate later work.

## M0: JUCE cutover

- [x] Pin JUCE 9.0.0 and compile a headless engine.
- [x] Make JUCE the authoritative project and snapshot owner.
- [x] Implement v2 revision-checked commands, undo, redo, MIDI import/export,
  audio-device initialization, and a self-test.
- [x] Make Tauri start and call the JUCE engine directly.
- [x] Make MIDI Agent Tools call the same engine endpoint.
- [x] Package Orbit Runtime 0.5.0, configuration, Skills, and the MIDI Tool
  service with the desktop installer.
- [x] Supervise the tool service, retry Runtime connections, and refresh the UI
  from JUCE after AI-side changes.
- [x] Remove Ardour source, sidecar, native integration, Skill, scripts, and
  Runtime registration.

## M1: production engine

- Split the prototype engine file into project, command, snapshot, audio,
  plugin, persistence, and transport modules.
- Persist projects atomically and recover the last clean revision.
- Add VST3/AU discovery, sandbox policy, fixed logical instrument presets, and
  missing-plugin recovery.
- Add real transport playback, scheduling, metronome, loop, offline render, and
  latency compensation.
- Add authenticated event streaming for meters and snapshot deltas.

## M2: arranging copilot

- Move chord analysis, chord timelines, harmony planning, humanize, drums,
  bass, accompaniment, and orchestration plans onto JUCE project IDs.
- Execute multi-track plans transactionally as one command group.
- Add deterministic preflight, postcondition checks, and automatic rollback.
- Add render-before/render-after A/B selection where objective analysis is
  possible.

## M3: productization

- Signed Tauri/JUCE installer and updates.
- Project migration and crash recovery.
- Privacy controls, opt-in diagnostics, and support bundles.
- JUCE commercial licensing and third-party asset/license verification.
