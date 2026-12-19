# Reidom CLI — independent project files

No Desktop, MCP, Orbit, account or API key is needed. Use the installed Windows root launcher, not a version-specific binary. In PowerShell, resolve `Get-Command reidom.cmd -CommandType Application`, or use the user's trusted installation path (e.g. an optional local `references/cli.json` field `launcher`). Check the path before running it. In a newly installed shell, PATH may be stale. If missing, request the launcher location or offer the CLI ZIP from [Releases](https://github.com/kouryu339/reidom/releases/latest). Install only when requested; verify SHA256SUMS.txt, extract the entire CLI ZIP to a fresh writable directory. Do not install Desktop to fix a missing CLI.

## Create or inspect the project first

For new music, including transcription and score requests, create a .reidom file and apply the musical edits below. Keep the final verified .reidom as the primary deliverable. For an existing work, use the specified file.

PowerShell examples below use `$cli` for the full trusted launcher path. Run in a writable working directory, quote paths, stop on nonzero exit, and choose fresh output names. Do not overwrite inputs or quietly create a demo to replace a missing project.

```powershell
$cli = (Get-Command reidom.cmd -CommandType Application -ErrorAction Stop).Source
& $cli --version
& $cli --help
```

- New blank project: `& $cli create song.reidom "Study" 96` (BPM 20–300). For a populated example instead: `& $cli demo demo.reidom`.
- Existing project: start with `& $cli inspect song.reidom`. The JSON has top-level `project_id`, `revision`, and `song`. Read `song.tracks[].id`, `song.clips[].id`, each clip's `track_id` and `notes[].id`. Use `snapshot` instead for UI state. Neither output is the original saved file.

## Read-only checks (when listed by --help)

```powershell
& $cli review song.reidom
& $cli review song.reidom --profile violin-track-id solo_string --profile kit-track-id drums
& $cli review-audio mix.wav
& $cli review-audio rendered-solo.wav --reference original-solo.flac
& $cli review-audio lead.wav --backing accompaniment.wav
```

Profiles are temporary: wind, solo_string, strings (section), bass, drums, pitched (general). Use exact track IDs. Harmony uses declared chord spans when present; otherwise bar-level candidates combine pitched parts. Key coverage describes duration in the scale, not a confidence score. Relative major/minor can tie. Check unresolved segments, truncation and intentional changes of harmony manually. See [audio review](audio.md#local-audio-review) for input requirements.

## Apply an edit

Use one UTF-8 JSON object without BOM per command file. This is the **manual command** interface, not MCP's `changes` array. The CLI supplies schema, source and session metadata. Never carry an edit_epoch across processes. For edits based on an existing revision, include the inspected project_id and base_revision at the top level. Re-inspect on conflict. Do not patch the project JSON.

Example on the blank study: save this as `track.json`.

```json
{"type":"tracks.add","payload":{"name":"Lead","instrument":"piano","create_clip":true,"start_beats":0,"duration_beats":4}}
```

```powershell
& $cli apply song.reidom track.json tracked.reidom
& $cli inspect tracked.reidom
```

Use the returned clip ID for Lead, not a guessed index. Replace CLIP_ID below and save as `notes.json`. Times are absolute project beats, not offsets from the clip. Keep every note inside its clip. For notes.paste supply 1–4096 notes, MIDI pitches 0–127, velocities 1–127 and channels 1–16.

```json
{"type":"notes.paste","payload":{"clip_id":"CLIP_ID","notes":[
  {"start_beats":0,"duration_beats":1,"pitch":60,"velocity":84,"channel":1},
  {"start_beats":1,"duration_beats":1,"pitch":64,"velocity":76,"channel":1},
  {"start_beats":2,"duration_beats":2,"pitch":67,"velocity":88,"channel":1}
]}}
```

```powershell
& $cli apply tracked.reidom notes.json phrase.reidom
& $cli inspect phrase.reidom
```

Verify target track, clip, note count, pitches and timing. For further edits chain the last verified output into a new file. Select by explicit IDs, not a previous session's selection. For example, to remove a requested note use `{"type":"notes.delete","payload":{"note_ids":["NOTE_ID"]}}`. Do not assume a command exists just because the desktop has a similarly named tool. On failure inspect any existing output before retrying.

## Finish sound in the file

Follow the sound and balance checks in SKILL.md. For example, chain these separate command files through `apply` with a real track ID and values appropriate to the part, not fixed defaults:

```json
{"type":"tracks.set_instrument","payload":{"track_id":"TRACK_ID","instrument":"starter.guitar"}}
```

```json
{"type":"routes.set_state","payload":{"track_id":"TRACK_ID","state":{"volume":0.72,"pan":-0.15}}}
```

For mix-only changes skip the instrument command. Inspect the last output and render that version for verification when possible. Do not switch a file task to a library just to discover presets.

## Deliver files or a browser view

Run requested exports against the last verified project file, using fresh destinations. Do not deliver MIDI or a PDF instead of the project. For PDF, open the saved project in Desktop and use score export; the file CLI has no PDF command.

```powershell
& $cli midi phrase.reidom phrase.mid
& $cli render phrase.reidom phrase.wav
& $cli export-web phrase.reidom preview.html
```

Check the files exist and contain the expected data (MThd for MIDI, RIFF/WAVE and audio samples for WAV). HTML embeds project data and is a silent viewer, not a public upload. Report paths, not a desktop-library change. Rendering is not proof of listening.

For interactive use run `& $cli serve phrase.reidom` (read-only). Use `--write` only for authorized in-place editing: changes persist to that file, one writer at a time. Add `--offline` to skip audio/MIDI initialization. Open the full printed loopback URL locally; its fragment is a secret, not for logs or sharing. Keep the server running only as needed; Ctrl+C in its terminal stops it. Never expose it to the network.

These file commands never manage a library. For a separate persistent library, sound imports, separation or local transcription, use the headless CLI MCP route in SKILL.md if `--help` advertises it. See [audio.md](audio.md) for consent, dependencies and older standalone adapters.
