# Local audio transcription

Pitched transcriptions include optional per-note `voice_hint` in notes.json. A bounded (64-line) pitch/time heuristic suggests file-local voice IDs, phrase indices and possible joins. Review against audio before assigning tracks and `performance.voice_id`. These are not instrument labels. Drum output and raw MIDI are unchanged.

For isolated kits or drum stems use [OaF Drums](https://huggingface.co/thebluescreen/oaf-drums-onnx/tree/771fd5529062b9f6f0b58f01cc4b9819db046f4a) (~6 MB; Magenta E-GMD checkpoint 569400, ONNX conversion by thebluescreen, Apache-2.0). Download on demand, not bundled. Use `{"action":"transcribe","model":"oaf-drums","path":"E:/audio/drums.flac","bpm":120}` after installation. The result is a draft on MIDI channel 10 (GM 36, 38, 48, 42, 51, 53, 49, 75). Velocities are estimates; note lengths are playback gates. Open hats and individual tom pitches are not separate outputs. Review the performance against the original or drum stem in an editable project.

For polyphonic instrument stems choose [Basic Pitch v0.4.0](https://github.com/spotify/basic-pitch/tree/v0.4.0).
Use model ID `basic-pitch` for download and transcribe, without language. Prefer
one isolated pitched instrument per file, not a drum kit. Rust runs the pinned
Spotify ONNX model at 22.05 kHz and decodes overlapping notes and approximate
velocities, without pitch bends. The model does not separate instruments.

Open Settings → Local models. Choose a writable local folder before downloading.
Changing the folder changes discovery and future output location; it does not move
or delete previously downloaded models. Pick a [GAME ONNX release](https://github.com/openvpi/GAME/releases/tag/v1.0.3)
and then choose a solo vocal WAV, FLAC or MP3. No audio is sent to a remote model.
The download client fetches only a pinned release asset and verifies its SHA-256.

The input limit is 512 MiB, 10 minutes, and 60 million source frames. BPM is a
grid choice, not detected tempo. The Standard MIDI file uses integer pitches and
constant velocity for GAME. notes.json preserves fractional GAME pitch and times in seconds.
Use the existing MIDI import action if the result should become part of a song.
No project is changed automatically.

## MCP

Refresh MCP tools after updating the desktop and its packaged tool service.
Call local_models once per step, for example:

1. {"action":"list"}
2. {"action":"download","model":"game-medium"}
3. {"action":"status","job_id":"<id from download>"}
4. {"action":"transcribe","model":"game-medium","language":"zh","bpm":75,"path":"E:/audio/vocals.flac"}
5. {"action":"status","job_id":"<id from transcribe>"}

Use zh, yue, en or ja. Only start transcription after the download is complete
(or ready). A failed job returns result.error; a successful transcription returns
result.midi_path, result.notes_path and result.note_count. Retry creates a new
output folder. The desktop runs one job at a time and retains the latest 32
receipts in memory. Switching folders or exiting clears receipts, not output.
Keep the application open during downloads and inference.

## Development

The Rust module crates/reidom-host/src/local_models owns the model catalog,
local worker and files. The existing stdio/gRPC tools forward authenticated
requests to a loopback-only endpoint; they do not execute model code.
For GAME, audio is mixed to mono, resampled to 44.1 kHz and segmented near low energy
with two seconds of context. Only onsets within the current window are emitted.
The CPU ONNX pipeline uses eight boundary refinement steps. No model weights
are bundled. Review upstream model terms before redistributing weights.

From crates/reidom-host run cargo test --release --lib local_models. The ignored
native_game test additionally requires GAME_TEST_ROOT (dedicated directory)
and GAME_TEST_AUDIO (local singing recording), and may download Medium.
Run node scripts/test-model-mcp.mjs <absolute audio file> from the repository
root with Reidom open and a model installed for a real MCP smoke test.
Pass basic-pitch as the second argument to explicitly download and test that model.
