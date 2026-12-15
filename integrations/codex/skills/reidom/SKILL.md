---
name: reidom
description: Install the local Reidom MCP connection and import local sound sources, create, inspect, arrange, or edit music projects in the Reidom library. Not for editing Reidom application source.
---

# Reidom

For a single pitched instrument stem (piano, guitar or bass), use the same local_models workflow with model `basic-pitch`, omit language. Notes may overlap; preserve their original times. Velocity is an estimate. Do not use it for drums.

For offline vocal transcription call `local_models` with `{"action":"list"}`. Download only on user request via `{"action":"download","model":"game-medium"}`. For a ready model use `{"action":"transcribe","model":"game-medium","path":"<absolute local vocal WAV/FLAC/MP3>","language":"zh","bpm":120}` (zh/en/ja/yue). Poll `{"action":"status","job_id":"<returned id>"}` until complete or failed. Read result.notes_path (seconds and fractional MIDI pitch) or use result.midi_path. BPM sets the MIDI grid, not tempo detection. Review note boundaries and vibrato before any separately authorized project edit.

Optional note performance (built-in, WAV sampler and SoundFont playback): e.g. `"performance":{"legato":true,"glide_ms":70,"vibrato":{"delay_ms":350,"rate_hz":5.5,"depth_cents":24},"expression":[[0,0.65],[0.6,1],[1,0.45]]}`. Set legato on both adjacent melodic notes, glide on the destination. Use gate 0.1–1 for staccato or sustain_beats 0–8 for tails. Curves expression, modulation, aftertouch (0–1), pitch_bend (±200 cents) take 1–32 strictly increasing [fraction of note 0–1,value] points. Omit performance to preserve; specifying it replaces the whole object, {} clears. Read existing values first. Do not apply vibrato or slides indiscriminately.

Read [references/app.json](references/app.json) for the path to the app-generated setup manifest. If it is missing, ask the user for the installation prompt from Reidom's 「接入智能体」 entry. Do not search their profile or read the private connection file into context.

## Install and verify

When the user asks to install and connect, copy the entire generated Skill directory into the client's skill location, including `references/app.json`. Register or update only the `reidom` stdio server using the manifest's exact `mcp.command` and `mcp.args`; preserve other services and existing client settings. Never paste tokens into the client configuration or chat. The adapter reads the private file itself.

Registration does not load tools into the current session. If `reidom_status` is absent from the client's tool list, ask the user to restart the MCP client (in Codex desktop, use **Settings → MCP servers → Restart**) and check in a fresh session. Do not claim that the current session can use Reidom merely because registration succeeded or a standalone adapter probe passed.

Call `reidom_status` through the client and verify `connected: true`. If the tool is present but the host is unreachable, ask the user to open Reidom and retry. Installation and verification do not authorize changes to any project.

When asked to import a local sound, call `import_sound_source` with its absolute host `path` (.sf2 or .reidom-source.json). Report the bank and presets from the receipt. This does not download sounds or assign tracks. Import alone is not permission to change a composition.

## Work on a composition

To create a new blank work when requested, call `project_create` with its `name`, a fresh UUID formatted as 32 lowercase hex characters, and optional `tempo` in BPM. It saves a 4/4 project without opening it. On retry reuse the same `request_id`; use the returned `project_id` for any subsequent edits.

1. Read `active_project_view` and, as needed, `library_index` from the setup manifest using file tools. Resolve the exact `project_id`; if the name is ambiguous, ask. When the ID is live, read its live view, including `revision`, `edit_epoch` and selection. Otherwise open the matching `archive_path` from the index, use `document.project` and its `revision`, and submit `edit_epoch: 0`. Saved tracks/clips/notes use `track_id` / `clip_id` / `note_id`; use those values as IDs in edit operations. Never edit the read files.
2. Read `project_schema` and the relevant `editing_guide` sections. If the user says “this part,” resolve the exact clips, tracks, or bars before editing. In manual mode only read or discuss; never switch modes. The host may reject writes while recording.
3. Submit the requested batch through `project_edit`. Use `mode: "validate"` before large or destructive batches. This does not change the project. Commit only the requested musical changes. Check the response and reread the target.
   For requested audio separation use Reidom's `disband_separate`: estimate with an absolute audio path, ask for explicit upload and credit approval, then submit with the same path, stems and quote. Check status by id and download FLAC files when ready. Never request credentials in chat or assume a separation created MIDI.
   To bind an imported SF2, upsert a track with `{"id":"lead","name":"Lead","instrument":"soundfont","soundfont":{"pack_id":"<installed id>","preset":0}}`. Use the actual pack ID and numeric preset from the import result or an existing binding, never a path or embedded data. Validate first. Omit both instrument and soundfont for mix-only edits. Switching to a starter instrument clears the binding.
4. On revision or edit-epoch conflict, locate the same target again and re-plan. If a receipt is missing, check the target and its edit history before retrying; do not assign a new request ID to repeat an unconfirmed write.

Describe the actual change by section and instrument. Do not claim playback, audio quality, or export without evidence.
