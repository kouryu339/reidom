# Creation foundation: implementation and verification

This records the initial build delivery. The later
[source-only workflow hardening](workflow-hardening.md) supersedes its marker UI,
master-output and scheduling limitations. Initial binary test results below do
not verify those later source changes.

This is the first delivery of the lightweight DAW foundation, not a claim of
professional DAW parity. The layout remains an AI workspace beside an arrangement,
with note editing opened separately. No new external instrument/plugin host was
introduced.

## Delivered

- Actual persisted sections and markers, instead of synthetic sections inferred
  from song length. Sections have a manual-mode editor and a synchronized timeline
  lane. Clicking a section seeks; editing its boundary does not stretch music.
- One song-level tempo and time signature, with matching arrangement ruler,
  piano-roll ruler, transport position, metronome and recording-bar placement.
  Stored note/clip/section times remain absolute quarter-note beats.
- Empty clips can accept their first note. In manual mode, piano keys and existing
  note clicks request a short audition through the selected built-in instrument.
- Track and main-output peak indicators. These are current block peaks, not
  loudness/true-peak meters or a mastering limiter. Main overload warns before the
  existing soft saturation stage. Meter polling does not change project revision.
- MIDI velocity, note channel, constant tempo, signature and track names retained
  on import/export. Channel controller/program events are preserved for export.
  MIDI export crops notes to clip boundaries; audio rendering truncates notes at
  the clip end rather than stretching them.
- WAV export renders an immutable project snapshot in a worker, in fixed-size
  blocks, to a temporary file. The UI offers whole-song/loop scope, sample rate,
  16/24-bit PCM, tail, progress and cancellation; a native file chooser selects the
  destination. Export is not silently truncated to ten minutes. Exports exceeding
  the classic RIFF 4 GB limit are rejected before writing.
- Cancellation and final destination replacement share a commit boundary. A
  cancellation before commit leaves an existing destination intact; cancellation
  after successful completion does not relabel the export as cancelled.
- Schema-checked AI edits cover sections, markers, signature and the existing EQ,
  compressor, delay and reverb. Nested effect edits preserve unrelated settings.
  Manual/AI exclusion, revision/epoch checks, atomic batches and undo remain in
  the engine. The arranging Skill and packaged tool description reflect this API.
- New responsibilities are split into MIDI I/O, song structure, audio feedback,
  offline renderer, frontend arrangement/audio modules and Rust audio commands.
- MSVC include-prefix probing fixes Ninja builds that previously tracked zero
  header dependencies on this localized compiler. Clean rebuilding removed a
  stale-object ABI mismatch observed as a self-test shutdown failure.

## Compatibility and limits

Project JSON keeps its existing schema identifier and adds `format_version: 2`.
Version 1 remains readable. Its synthetic section/marker metadata is not promoted
to real song structure; notes and clips remain the musical source. Unsupported
future versions are rejected.

Variable tempo/signature maps, SMPTE MIDI and asynchronous type-2 MIDI are rejected
explicitly, leaving the active project unchanged. Controller, pitch-bend and
program messages currently round-trip only: the built-in voices do not perform
their expression semantics, and these preserved track-level events do not follow
manual note moves. The import UI reports this limitation.

The existing six oscillator-based voices remain; this delivery does not add a
sample library, sustain-pedal playback, VST3 hosting, microphone recording, master
bus automation, plugin latency compensation or advanced mixing. Markers are
persisted, MIDI-compatible and AI-editable, but do not yet have a dedicated visual
marker editor. The local engine API still uses the existing loopback trust model;
meter polling is not an authenticated event stream.

## Verification

Run from the repository root:

```powershell
./scripts/build-juce-engine.ps1 -Clean
node scripts/test-creation-foundation.mjs
node scripts/test-creation-ui.mjs
node scripts/test-document-edit.mjs
./build/engine-ninja/reidom-engine_artefacts/Release/reidom-engine.exe --self-test
```

The foundation regression starts a separate engine with a temporary document
directory. It checks MIDI round-trip metadata and CC data, atomic rejection,
section undo/redo, JSON migration, AI effect deep merges and validation, nonmutating
audition/meters, a WAV longer than ten minutes with actual PCM data, responsive
health during export, cancellation protection, late cancellation and 6/8 position
round-trips. It never calls a remote model or uses a user's song.

The UI math test checks dB meter scaling and signature-aware position conversion.
The existing document-edit regression covers atomic edits, rollback, manual/AI
ownership and epochs, continuation versus stretching, undo/redo and publication.
The Python MIDI-tools suite contains 24 regression tests. These do not replace
physical MIDI-device tests, listening tests or desktop interaction acceptance.

Desktop builds use `npx tauri build --no-bundle` from `apps/studio-web`. Its
before-build step stages the runtime and builds the frontend. If rebuilding the
Python tool sidecar, supply `AI_FRAMEWORK_DIR` for the local matching runtime SDK;
machine-specific paths and credentials must not be committed.

The final build must use the checked-in application identifier
`ai.reidom.console`, not the temporary `ai.reidom.verification` test override.
Per user direction, this delivery stops at builds and automated verification:
native dialogs, layout at supported window sizes, real audio monitoring and
end-to-end GUI editing have not been accepted by desktop interaction testing.

Verified for this delivery (2026-11-10): Release engine and formal-identifier
desktop builds completed; all three Node regression scripts and engine self-test
passed, with normal self-test exit. Rust library tests passed 3/3 and Python
MIDI-tools tests passed 24/24. The delivered engine/tool sidecars match their
staged inputs by SHA-256. The formal executable contains `ai.reidom.console`,
not the temporary test identifier. No installer, commit or push was produced.
Vite still reports pre-existing large conversation/diagram bundles; their size
is a remaining performance task, not a failed production build.
