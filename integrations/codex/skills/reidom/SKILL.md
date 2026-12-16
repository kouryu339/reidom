---
name: reidom
description: Install the local Reidom MCP connection to separate stems, transcribe audio to MIDI, import sound sources, or create, inspect and edit Reidom music projects. Not for editing Reidom application source.
---

# Reidom

Optional note performance (built-in, WAV sampler and SoundFont playback): e.g. `"performance":{"legato":true,"glide_ms":70,"vibrato":{"delay_ms":350,"rate_hz":5.5,"depth_cents":24},"expression":[[0,0.65],[0.6,1],[1,0.45]]}`. Set legato on both adjacent melodic notes, glide on the destination. Use gate 0.1–1 for staccato or sustain_beats 0–8 for tails. Curves expression, modulation, aftertouch (0–1), pitch_bend (±200 cents) take 1–32 strictly increasing [fraction of note 0–1,value] points. Omit performance to preserve; specifying it replaces the whole object, {} clears. Read existing values first. Do not apply vibrato or slides indiscriminately.

Read [references/app.json](references/app.json) for the path to the app-generated setup manifest. If it is missing, ask the user for the installation prompt from Reidom's 「接入智能体」 entry. Do not search their profile or read the private connection file into context.

## Install and verify

When the user asks to install and connect, copy the entire generated Skill directory into the client's skill location, including `references/app.json`. Register or update only the `reidom` stdio server using the manifest's exact `mcp.command` and `mcp.args`; preserve other services and existing client settings. Never paste tokens into the client configuration or chat. The adapter reads the private file itself.

Registration does not load tools into the current session. If `reidom_status` is absent from the client's tool list, ask the user to restart the MCP client (in Codex desktop, use **Settings → MCP servers → Restart**) and check in a fresh session. Do not claim that the current session can use Reidom merely because registration succeeded or a standalone adapter probe passed.

Call `reidom_status` through the client and verify `connected: true`. If the tool is present but the host is unreachable, ask the user to open Reidom and retry. Installation and verification do not authorize changes to any project.

When asked to import a local sound, call `import_sound_source` with its absolute host `path` (.sf2 or .reidom-source.json). Report the bank and presets from the receipt. This does not download sounds or assign tracks. Import alone is not permission to change a composition.

## Check for updates

When asked about desktop updates, read the local JSON file at the setup manifest's optional `update_status` path. This is the last successful desktop check, not a live MCP request. Report `current`, `latest`, `prerelease`, `update_available` and the time (`checked_at` is Unix seconds). Missing, invalid, future-dated or day-old data cannot confirm availability. For fresh results ask the user to choose Settings → General → Check for updates, then reread. Do not run commands from cached data.

For CLI updates, run the trusted installed `reidom check-update` when requested. It checks GitHub against that CLI binary, not the desktop version. Neither check authorizes a download, installation or project change.

Only on explicit user request, use the trusted versioned Windows CLI root launcher `reidom.cmd update --yes` for a stable upgrade or `reidom.cmd update --rollback` to switch back. Verify via the same launcher with `--version`. Desktop updates are independent: Settings → General, then quit normally and reopen via Start-Reidom.cmd. Never bypass a missing or failed signature. Recheck the setup manifest after switching versions; existing MCP registrations may still point at an older executable.

## Audio to MIDI

1. **Identify the requested output.** Separate audio stems, MIDI files and a Reidom project are distinct deliverables. Check the client's actual tools and host access to the absolute local file. For an isolated voice or single pitched instrument, skip separation. For a full mix, plan separation first. If unavailable, offer existing stems or ask before a rough whole-mix attempt; accompaniment can cause extra or missing notes. Never silently substitute another service or upload.
2. **Quote before upload.** Disband is the only integrated cloud separator. For authorized separation, use `disband_separate` with `{"action":"estimate","path":"<absolute audio path>"}` (six stems by default; use `catalog` for optional `stems`). The estimate sends duration and stem IDs, not audio. Inspect `configured`, `credits`, `stems` and `quote`. If unconfigured or authentication fails, stop and direct the user to Settings → Audio separation (音频分轨) to save their Disband key. Never request keys in chat. A stored key does not prove access. [Disband credits](https://disband.io/docs/credits) currently lists 200 free credits per account per day shared with the web app. Terms may change; this tool does not report remaining balance. For free-only requests, have the user verify sufficient remaining credits before submission.
3. **Wait for explicit approval** of the file, upload to Disband, stems and estimated spend, even for free credits. Submit with `action: "submit"`, the same path and stems, and the returned quote. Re-estimate and reconfirm changes. Retain the job `id`; poll `status` by id and use `download` by id only when ready. Check FLAC paths, silent stems and timing metadata. Stop on failure or timeout; resume by ID, or check Disband history if submission is uncertain. Never blindly resubmit.
4. **Choose a local model.** Desktop MCP only: call `local_models` with `{"action":"list"}`; prefer current `bytes` and `ready` over the approximate downloads below. For solo vocals choose `game-small` (~46 MB) on constrained hardware, `game-medium` (~180 MB) as a starting point, or compare `game-large` (~362 MB) on difficult phrases when CPU time and memory allow. Larger models may help, not guarantee accuracy; download size is not RAM usage. For one pitched instrument per file (including chords), use `basic-pitch` (~230 KB), omit language, allow overlapping notes and treat velocity as estimated. Neither model is a drum transcriber. Report unsupported or mixed stems instead of inventing parts.
5. **Run one job at a time.** Only download on user request, e.g. `{"action":"download","model":"game-medium"}`. Once ready, use e.g. `{"action":"transcribe","model":"game-medium","path":"<absolute local vocal WAV/FLAC/MP3>","language":"zh","bpm":120}`. Choose the actual language (zh/en/ja/yue). BPM sets a grid, not tempo detection. Keep Reidom open. For each running job poll `{"action":"status","job_id":"<returned id>"}` at intervals. On failure report `result.error`; on timeout retain the ID and stop. On completion check `result.midi_path`, `result.notes_path` and `result.note_count` before reporting success.
6. **Review and deliver.** Preserve raw outputs. Align stems to a common time origin; do not trim each to its first note. Use seconds and the target tempo map when mapping to beats. Where audio is available, compare repeated phrases, attacks, rests, octave overtones and vibrato against the stem. Preserve intentional repeats, pickups and chord overlaps. Flag uncertain corrections by time or bar; distinguish proposed edits from verified listening. Only create or modify a project when requested, using the composition workflow below. Validate the batch first, then read back track assignments, timing and note counts. Report partial results separately.

External preprocessing scripts or arbitrary ONNX files do not register as Reidom models. With authorization, use compatible local outputs (stems or MIDI) separately. For new sounds, acquire permitted files only with user approval and use the local import workflow; downloading, importing and assigning a preset are separate actions.

## Work on a composition

To create a new blank work when requested, call `project_create` with its `name`, a fresh UUID formatted as 32 lowercase hex characters, and optional `tempo` in BPM. It saves a 4/4 project without opening it. On retry reuse the same `request_id`; use the returned `project_id` for any subsequent edits.

1. Read `active_project_view` and, as needed, `library_index` from the setup manifest using file tools. Resolve the exact `project_id`; if the name is ambiguous, ask. When the ID is live, read its live view, including `revision`, `edit_epoch` and selection. Otherwise open the matching `archive_path` from the index, use `document.project` and its `revision`, and submit `edit_epoch: 0`. Saved tracks/clips/notes use `track_id` / `clip_id` / `note_id`; use those values as IDs in edit operations. Never edit the read files.
2. Read `project_schema` and the relevant `editing_guide` sections. If the user says “this part,” resolve the exact clips, tracks, or bars before editing. In manual mode only read or discuss; never switch modes. The host may reject writes while recording.
3. Submit the requested batch through `project_edit`. Use `mode: "validate"` before large or destructive batches. This does not change the project. Commit only the requested musical changes. Check the response and reread the target.
   To bind an imported SF2, upsert a track with `{"id":"lead","name":"Lead","instrument":"soundfont","soundfont":{"pack_id":"<installed id>","preset":0}}`. Use the actual pack ID and numeric preset from the import result or an existing binding, never a path or embedded data. Validate first. Omit both instrument and soundfont for mix-only edits. Switching to a starter instrument clears the binding.
4. On revision or edit-epoch conflict, locate the same target again and re-plan. If a receipt is missing, check the target and its edit history before retrying; do not assign a new request ID to repeat an unconfirmed write.

Describe the actual change by section and instrument. Do not claim playback, audio quality, or export without evidence.
