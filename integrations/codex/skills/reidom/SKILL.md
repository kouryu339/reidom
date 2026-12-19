---
name: reidom
description: Use Reidom to compose, edit or review music (编曲、音轨、音符、编曲检查、混音分析), compare isolated melodies, process .reidom files via CLI, export WAV/MIDI, or use CLI or Desktop MCP. Also for Reidom setup, stem separation, transcription and sound import. Not for application source changes.
---

# Reidom

Respond in the user's language. Choose the target **before** checking any connection. File commands, CLI MCP and Desktop MCP are independent routes.

**Project first, exports second.** Every music-making task (composition, arrangement, transcription, reconstruction or score preparation) requires an editable Reidom project, even if the user asks for a MIDI or PDF. Create a new .reidom file or library project for a new work; use the identified project for existing work. Write the music as tracks, clips and notes via CLI apply or MCP project_edit. Save and read back the result. An empty project alongside independently generated files does not count.

Deliver the project path or library name, ID and revision first. Produce requested exports only from that verified project version. If the route lacks PDF export, provide the project and explain how to export its score from Desktop; do not substitute a standalone score or invent a command. For export-only requests on existing work, verify and use the requested revision unchanged. Read-only questions, setup and separation-only jobs are not requests to compose or edit.

| User intent | Route |
| --- | --- |
| “把这个 .reidom 转成 WAV”, “Write a standalone song”, batch export, browser preview | **CLI**. Read [references/cli.md](references/cli.md). Start with the file or create one. Do not read app.json, call MCP or ask to open Desktop. |
| Headless MCP, a CLI workspace, or persistent library editing without Desktop | **CLI MCP**. Use the headless section below. |
| “改当前选中的主旋律”, Desktop library, live playback context, library project by name or ID | **Desktop MCP**. Verify the host and use the library workflow below. |
| Import a sound bank, separate audio, transcribe stems | Check actual capabilities. Use the requested MCP host; prefer CLI MCP when Desktop is absent. For audio read [references/audio.md](references/audio.md) first, including standalone separation if available. MIDI **export** from a project is not transcription. |

Treat automatic transcription as a draft. Unless the user requests raw output only, agents able to compare and edit must refine it against the original recording or corresponding audio stem before delivery, within the requested scope. Follow the [audio review steps](references/audio.md); disclose any unverified parts.

If no destination was specified, prefer a standalone file for a new deliverable unless the conversation identifies the desktop library. Clarify ambiguous existing targets. A local file is not a live library project, even with the same name.

**When MCP is offline:** continue independent file work, including create, inspect, apply, render, MIDI and HTML. For library-only work offer an exported copy if it meets the goal; never substitute a blank song, edit a library backing file, bypass manual mode or imply that a copy syncs back. Request Desktop only for the remaining desktop-dependent step. If the user needs both, report each result separately.

## Headless CLI MCP

Use the trusted CLI package whose `--help` includes `mcp`. Old file-only releases cannot host it. No Desktop, app.json, Orbit service or separate Python installation is needed. Only when asked to connect, add a separate stdio server (e.g. `reidom-cli`): command = absolute path to `bin/reidom.exe`, args = `["mcp","--workspace","E:/Music/Reidom"]` with a user-chosen local directory. Preserve existing servers. Reload the client if necessary. Use one persistent server per workspace; close its client before switching binaries. Never point the workspace at Desktop data.

Verify `reidom_status({})` on that server: require `connected: true`, `host: "cli"` and the intended `workspace`. Use its returned `library_index`, `project_schema` and `editing_guide` directly, not a Desktop manifest. Use the saved-project workflow below (no active selection). Keep calls on this same server. Check `list_sound_sources` before binding presets. Sound packs, installed models and Disband credentials are shared per Windows user, not isolated by workspace.

For an explicit Desktop launch request (0.1.6+), use the trusted root Start-Reidom.cmd with one target: `--project-id ID` reopens a Desktop library entry; `--project "D:\Music\song.reidom"` imports a copy; `--midi "D:\Music\song.mid" --name "Title"` creates a work. Prefer an existing Desktop ID over reimporting a file. Do not use a CLI workspace ID as a Desktop ID. Verify the opened project before editing; launching alone is not confirmation.

- Import only on request: `project_import({"path":"E:/Music/song.reidom"})` saves a copy; use the returned `id`. Inspect the index before any retry because a collision creates a new copy.
- Export with `project_export({"project_id":"…","expected_revision":1,"format":"midi"})` using the actual saved revision. Formats: `reidom`, `midi`, `wav`. Report the new path under `exports/`. There is no automatic synchronization with Desktop or the input file.

## Desktop MCP only

Check the current client's tools. Call `reidom_status` with `{}` and require `connected: true` for live work. If host is cli, this is not the Desktop server. Check each required tool separately. For library paths or registration, read the locally generated `references/app.json` → `setup_path` → setup manifest. If missing, use Desktop's **Connect agent / 接入智能体** prompt to locate it. Never search the profile or read private connection contents.

### Install and verify

When requested, install the entire Skill folder including its references. File commands need no app.json or server registration. For Desktop add its local references/app.json; preserve any local CLI launcher hint and customizations. If an older Desktop export lacks the CLI guide, keep the newer multi-route instructions and merge only the locator.

Only when asked to connect Desktop, register or update the `reidom` stdio server using the manifest's exact `mcp.command` and `mcp.args`; preserve other services and existing client settings. Never paste tokens into the client configuration or chat. The adapter reads the private file itself.

Registration does not load tools into the current session. If `reidom_status` is absent from the client's tool list, ask the user to restart the MCP client (in Codex desktop, use **Settings → MCP servers → Restart**) and check in a fresh session. Do not claim that the current session can use Reidom merely because registration succeeded or a standalone adapter probe passed.

If the host is unreachable and the task requires it, ask the user to open Reidom and retry. Installation and verification do not authorize changes to any project.

## Both MCP hosts

When asked to import a local sound, call `import_sound_source` with its absolute host `path` (check the host tool description: older versions accept only .sf2 or .reidom-source.json; newer hosts also import basic SFZ, Vorbis SF3, Decent Sampler, Bitwig multisample, PCM DLS/simple GIG, EXS24 and WAV/FLAC/AIFF). Use relative samples under the mapping folder. Converted mappings may omit articulation switches, effects or scripts; check the preset and disclose limitations. Kontakt requires its VST3, not direct NKI import. Report the bank and presets from the receipt. This does not download sounds or assign tracks. Import alone is not permission to change a composition.

### Work on a composition in the selected library

For a new work in the selected library, call `project_create` with its `name`, a fresh UUID formatted as 32 lowercase hex characters, and optional `tempo` in BPM. It saves a 4/4 project without opening it. On retry reuse the same `request_id`; use the returned `project_id` for any subsequent edits.

1. On CLI use the returned index. On Desktop read `active_project_view` and, as needed, `library_index` from the setup manifest using file tools. Resolve the exact `project_id`; if the name is ambiguous, ask. When the Desktop ID is live, read its live view, including `revision`, `edit_epoch` and selection. Otherwise open the matching `archive_path` from the index, use `document.project` and its `revision`, and submit `edit_epoch: 0`. Saved tracks/clips/notes use `track_id` / `clip_id` / `note_id`; use those values as IDs in edit operations. Never edit the read files.
2. Read `project_schema` and the relevant `editing_guide` sections. If the user says “this part,” resolve the exact clips, tracks, or bars before editing. In manual mode only read or discuss; never switch modes. The host may reject writes while recording.
3. Submit the requested batch through `project_edit`. Use `mode: "validate"` before large or destructive batches. This does not change the project. Commit only the requested musical changes. Check the response and reread the target.
   To bind an imported bank (including converted sample maps), upsert a track with `{"id":"lead","name":"Lead","instrument":"soundfont","soundfont":{"pack_id":"<installed id>","preset":0}}`. Use the actual pack ID and numeric preset from the import result or an existing binding, never a path or embedded data. Validate first. Omit both instrument and soundfont for mix-only edits. Switching to a starter instrument clears the binding.
4. On revision or edit-epoch conflict, locate the same target again and re-plan. If a receipt is missing, check the target and its edit history before retrying; do not assign a new request ID to repeat an unconfirmed write.

Describe the actual change by section and instrument. Do not claim playback, audio quality, or export without evidence.

## Separate musical voices before arranging

Stem count is not track count. Trace strings, winds and brass through chords and clip boundaries. Check solos for sustained polyphony. Separate instruments needing independent sound or mix; keep compatible divisi on one track. Preserve intentional double stops, piano chords, guitar resonance and percussion.

If the host schema supports it, use stable track-local IDs on the same MIDI channel across clips, e.g. `"performance":{"voice_id":"vn1","legato":true,"transition_ms":85}`. Mark both notes of a connected pair. Destination transition (5–200 ms) shortens for brief notes and leaps. Try 45–65 ms for flute/clarinet, 80–100 for violin, 100–140 for cello/horn. Leave gaps for breaths and bow changes. Match adjacent expression curve endpoints and preserve existing performance fields.

## Check sections and phrases before mixing

Plan form before writing clips and revisit boundaries after refining notes. Distinguish song sections (changes in function, harmony, recurring themes or texture), phrases (breaths, pickups, cadences and answers within each part), and clips (editable units). Follow meter and tempo changes. Four or eight bars are hypotheses, not cut points. For transcription verify against the recording, not model windows or gaps in one stem.

For full works, write meaningful, ordered, non-overlapping sections when supported. Group each part into independently editable musical ideas; avoid both one song-long clip and fragments for every short rest. Let a pickup belong to its upcoming phrase, a held bass cross the chorus boundary and an answering guitar enter late. Leave inactive passages empty. Do not force all tracks to split together.

Review both sides of transitions in context. Keep notes inside their clips; move a clip boundary or keep the phrase together rather than truncating, duplicating or retriggering a sustained note. When regrouping existing notes preserve absolute timing, durations and performance. Check for lost pickups, unintended gaps or overlaps and repeated-section variations. Flag ambiguous boundaries rather than inventing precision.

## Review without changing the music

Check actual CLI help or MCP tools, not a version number. For a review request, inspect without writing. For a full arrangement or refined transcription, review after note edits and recheck after relevant corrections. Use `review FILE` for a standalone project or `project_review` with the exact project_id and expected_revision for an MCP library. On revision conflict reread and discard stale findings. For external sounds, specify known playing families for this check only, e.g. `"profiles":{"vn":"solo_string","kit":"drums"}`. Do not guess from the number of stems.

Read `playback` first (lost notes or unavailable sounds). Treat `listen` as hypotheses: cite bar, seconds and note IDs, audition surrounding music and check intentional divisi, inversions, dissonance and pickups. Inspect counts, not just the three examples per issue per track. A score review does not hear the render, pedal or effects. Do not try to drive findings to zero.

For audio checks use [audio review](references/audio.md#local-audio-review) on existing or authorized renders of the verified revision. Separate measured evidence from listening. If review tools are unavailable, use score inspection or actual listening where possible and state the gaps. Do not install updates, upload audio or switch hosts just to run a check. In an editing task correct supported issues in scope and compare the same passage again; stop when remaining choices are subjective or evidence is insufficient.

## Finish the sound before delivery

For a complete composition, arrangement or refined transcription, **after the last note edits and before export**, do the following in the editable project. Correct notes alone are not a finished mix. Respect raw, notes-only, local edits, export-only and explicit sound constraints; do not remix unrelated tracks.

1. **Cast each part.** Inspect bindings and available presets. On CLI MCP call `list_sound_sources`; elsewhere use the host inventory if exposed, known working project bindings and supported bundled sounds. Try suitable installed sounds before settling for generic defaults. Assign the best supported match to new or placeholder tracks. Preserve intentional choices. Check register, attack, sustain, drum keys and missing packs; a fallback piano is not proof the desired preset loaded.
2. **Balance after assigning sounds.** Set levels by musical role in the ensemble, not equal values across tracks. Keep the lead intelligible, separate kick and bass, pull back masking accompaniment and check fills at section changes. Use pan, gain automation or effects only where helpful. For reconstructions compare relative levels and space to the original mix, not normalized solo stems. Write the decisions into the project, not just a rendered file.
3. **Verify the final revision.** Read back instruments, presets, levels and pan. When available, render or audition a sparse and a dense passage; check silent parts, clipping and masking, correct problems and recheck before exporting. Report key sound choices, mix adjustments, dependencies and anything unverified. If changes are unnecessary, explain why; if blocked, identify what remains rather than calling the mix finished.

For new acoustic parts prefer a high-quality sampled preset suited to the part's register, articulation and style. Check available sounds before binding. For portable projects prefer bundled samples: starter.piano, starter.guitar, starter.bass, starter.drums, or a matching orchestral/band patch from the schema. Use a better installed preset when appropriate and disclose external dependencies. Verify key coverage (especially drum mapping), velocity response and balance. Do not assume a larger bank sounds better, replace existing bindings unasked, download sounds without permission, or claim to have listened without audio access.

## Note performance

Optional note performance (built-in, WAV sampler and SoundFont playback): e.g. `"performance":{"legato":true,"glide_ms":70,"vibrato":{"delay_ms":350,"rate_hz":5.5,"depth_cents":24},"expression":[[0,0.65],[0.6,1],[1,0.45]]}`. Set legato on both adjacent melodic notes, glide on the destination. Use gate 0.1–1 for staccato or sustain_beats 0–8 for tails. Curves expression, modulation, aftertouch (0–1), pitch_bend (±200 cents) take 1–32 strictly increasing [fraction of note 0–1,value] points. Omit performance to preserve; specifying it replaces the whole object, {} clears. Read existing values first. Do not apply vibrato or slides indiscriminately.

## Check for updates

When asked about desktop updates, read the local JSON file at the setup manifest's optional `update_status` path. This is the last successful desktop check, not a live MCP request. Report `current`, `latest`, `prerelease`, `update_available` and the time (`checked_at` is Unix seconds). Missing, invalid, future-dated or day-old data cannot confirm availability. For fresh results ask the user to choose Settings → General → Check for updates, then reread. Do not run commands from cached data.

For CLI updates, run the trusted installed `reidom check-update` when requested. It checks GitHub against that CLI binary, not the desktop version. Neither check authorizes a download, installation or project change.

Only on explicit user request, use the trusted versioned Windows CLI root launcher `reidom.cmd update --yes` for a stable upgrade or `reidom.cmd update --rollback` to switch back. Verify via the same launcher with `--version`. Desktop updates are independent: Settings → General, then quit normally and reopen via Start-Reidom.cmd. Never bypass a missing or failed signature. Recheck the setup manifest after switching versions; existing MCP registrations may still point at an older executable.
