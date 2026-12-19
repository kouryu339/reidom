# Local sound sources

Use **Configuration → Import local sound source…** and then **Add track → Instrument library** or **Change sound**. Select a file directly or choose its sibling `.reidom-source.json` descriptor. Local banks are copied or converted to PCM SF2 during import. They do not require the original sample folder during playback.

| Input | What is imported |
| --- | --- |
| SF2 / SF3 | Existing PCM SF2 support; SF3 with individually Vorbis-compressed samples, not mixed compression. |
| SFZ | Basic control/default_path, global, master, group and region mappings; keys (C4 = 60), velocity ranges, tuning, attenuation, attack, release, explicit forward loops, nested includes and first/legato layers. Also supports the sequence, release, switch and CC1 subset below. |
| Decent Sampler | Basic groups and sample assignments from .dspreset or a ZIP .dslibrary with one preset. Extract multiple presets and select one manually. |
| Bitwig .multisample | ZIP with multisample.xml at its root; basic key, velocity, gain, tuning and forward loop mapping. |
| DLS / GIG | PCM wave pools and simple key/velocity regions. No compressed GIG, dimension switching or DLS articulators. |
| EXS24 | Basic little-endian TBOS/JBOS zone and sample records. Put samples next to the EXS; original absolute paths are not followed. No group logic. |
| WAV / FLAC / AIFF | Single-sample preset rooted at C4. For other pitches use SFZ or the track sample picker. Directly embedded samples and drum pads have a separate 512 KiB / 8 second limit per sample and 2 MiB per project. |
| Kontakt | Load a separately installed Kontakt VST3 and select NKI/NKM inside the plug-in. No native Kontakt parser. |

These are mapping imports, not emulations of sampler engines. Stereo PCM is retained in newly converted banks. Reimport the source if the old bank was flattened. UI, scripting, effects, advanced modulation and sample offsets may be omitted or approximated. Check the resulting sound before relying on it. Use relative WAV/FLAC/AIFF paths inside the mapping folder. No URL, parent traversal or external sample links.

### Large banks

On 64-bit hosts local PCM SF2 and SFZ-derived SF2 banks can reach 3 GiB each including metadata. SFZ reads up to 6 GiB of source data, 128 MiB per sample (encoded and decoded), and writes normalized 16-bit PCM to a temporary bank in the selected library. Allow enough space for that bank even when reimporting. Other import formats retain the 128 MiB limit. At most 4096 regions, 24 candidate layers per key **at a given velocity** per preset and 131072 total key/velocity index entries. Static envelopes accept ampeg_dynamic=0/1; dynamic CC envelope modulation is not implemented.

Imports run one at a time. Wait for the receipt before assigning a track. On import_busy wait and retry. After a timeout check the library first; an unchanged import yields the same content ID. Banks above 32 MiB use read-only file mapping. Initial binding verifies the entire SHA-256, so allow time before playback. Do not modify bank files in place. During playback a worker warms mapped sample pages for scheduled notes up to 320 ms ahead, capped at 1024 page touches per pass. See audio.telemetry counters prefetch_page_touches and prefetch_budget_hits. These are not disk read counts or a residency guarantee: cold storage, seeks or live MIDI can still cause page faults.

SFZ attack regions with `loop_mode=one_shot` play through MIDI note-off (up to 100 seconds of scheduled sample length). For mutually exclusive hits such as hi-hats, use matching `group=3 off_by=3` on each region (IDs 1–127). All layers of a key must agree on its group. The next hit in that track and channel fades out earlier hits in 5 ms. Simultaneous hits do not mute one another. Cross-group rules are not supported.

For [SMDrums](https://github.com/sfzinstruments/SMDrums) with 3358 mapped regions, run `node scripts/prepare-smdrums.mjs "PATH/TO/SMDrums-HEAD"` from this repository, then import the generated `Reidom-SMDrums-OneShot.sfz` from the library root. This optional adapter keeps original samples, MIDI keys and velocity ranges, enables one-shot playback and hi-hat muting, and approximates random alternates with cyclic selection. Custom CC mixing and envelopes are not reproduced. It never overwrites files.

SFZ phrasing:

- Put `#include "parts/strings.sfz"` on its own line. Each include resolves from the including file; samples resolve from the main mapping and its `default_path`. Use local .sfz, .sfzh, .inc or .txt files without parent traversal. Limits including the main file: 16 levels, 256 file reads, 1 MiB of mapping text.
- Use `trigger=first` for detached attacks and `trigger=legato` for overlapping notes on the same channel. A release tail alone does not trigger legato. The default `trigger=attack` plays in both cases. Legato requires separate regions if the sound should change.
- `ampeg_release=0.12` fades out over 120 ms after note-off (0–100 seconds, subject to available sample data and render tail). It does not trigger a separate sample or change MIDI note lengths. Reimport the original mapping and select the new bank to replace an earlier flattened version.

- Use `seq_length` and `seq_position` (1-based) for deterministic round robin per channel and pitch in project playback. `trigger=release` selects a separate sample on release. The amplitude envelope supports attack, hold, decay, sustain and release. `loop_crossfade` is in seconds, capped at half the loop.
- Pair `xfin_locc1` / `xfin_hicc1` with `xfout_locc1` / `xfout_hicc1` on adjacent layers for CC1 blending. CC7 and CC11 still scale volume. This is not a general MIDI modulation matrix.
- For `sw_last`, map the switch note number to a name. Set that name on each affected note. Without a switch the sampler defaults to the first non-release switched region for the pitch; unswitched regions remain eligible.

Project JSON excerpts (merge these fields into existing objects; this is not a complete document):

```json
{
  "track": {"articulation_map":[{"name":"arco","key":24},{"name":"pizz","key":25}],"bus":1,"room_send":0.12},
  "note": {"performance":{"voice_id":"vln1","articulation":"arco","legato":true,"transition_ms":85,"dynamics":[[0,0.35],[1,0.75]]}},
  "master": {"bus_gains":[0.9,1,1,1],"limiter":true}
}
```

Use the same voice ID and MIDI channel on successive legato notes within a track, including across clip boundaries. Use a different ID for each independent line. Omit transition_ms for adaptive timing. Set ending to "breath" or "rebow" on the outgoing note for a break. Dynamics positions and levels are normalized per note; use MIDI CC1 across notes for continuous control of mapped layers. VST3 receives channel events and mapped switch notes, not the sampler's per-note dynamics. Plugin support varies.

### Groups, room and metering

In manual mode choose a destination and room send in each track mixer. Open Master → Groups & room to edit a group or the shared return. Group buttons show the number of assigned tracks. Changes in that dialog apply together on Save.

- Bus 0 is direct. Buses 1–4 sum their tracks after track inserts and alignment, then process group EQ, compression, delay and reverb, in that order. Group gain (0–1.5) follows the inserts. The optional master field `bus_effects` contains exactly four objects using the track effects format, e.g. `[{},{"compressor":{"enabled":true,"threshold_db":-18,"ratio":3}},{},{}]`. Sending a new array replaces all four racks.
- Track `room_send` (0–1) taps the signal before group inserts and follows group gain. Master `room_size` (default 0.64) and `room_return` (default 1) range from 0 to 1. Individual stems omit group processing, shared room and master processing.
- The optional stereo-linked limiter uses 128 frames of lookahead and 4× windowed-sinc intersample detection, targeting −1 dBTP. Off preserves the legacy saturation path. This is an estimate, not a certified broadcast meter or a guarantee after lossy encoding.
- Master readings show momentary loudness (400 ms) and estimated output true peak. For a completed mix check render.status for peak_dbfs, true_peak_dbtp, rms_dbfs and integrated_lufs (null without qualifying blocks).

### Audio load

Engine `audio.telemetry` reports the current device's callback budget in milliseconds, smoothed load and decaying peak as percentages of this budget, and cumulative deadline misses since device start. A 100% load uses one full buffer period. This measures wall time inside the callback, not system CPU usage or driver-reported dropouts. Compare VST3 dropouts separately. Track bank_bytes estimates heap allocations; mapped_bank_bytes reports file mapping length, not physical RAM. unique_bank_bytes and unique_mapped_bank_bytes count shared banks once across the current snapshot, excluding plugin memory, OS page residency, history and buffers.

Playback precomputes per-key sample rates and static layer candidates. Dynamic layers still follow CC1. Internal expression, volume, pressure and dynamic-layer events after time zero ramp over 5 ms. This does not rewrite MIDI events, smooth the pedal, or change VST3 controller delivery.

### Solo lines and voice automation

Optional track fields for arranged notes (not live monitoring):

```json
{
  "monophonic": true,
  "voice_curves": [{
    "voice_id": "vln1",
    "expression": [{"beat":0,"gain":0.6},{"beat":4,"gain":1},{"beat":8,"gain":0.55}],
    "dynamics": [{"beat":0,"gain":0.25},{"beat":6,"gain":0.9}]
  }]
}
```

Monophonic mode is off by default. It keeps the highest simultaneous pitch across the track and lets each later onset take over without resuming older notes. It ignores recorded sustain pedal and cuts old sampler tails while allowing legato transitions. Source notes are unchanged. Leave it off for divisi, chords, drums and double stops. VST3 receives a single line of note events; the plugin controls release tails.

Open the track mixer → Performance in manual mode. Select a voice, click to add points or drag to adjust. Save commits both lanes and the mode as one undoable change. For unassigned notes use an empty string for voice_id.

For the internal engine, match voice_id to note performance.voice_id. Each line can span clips. Use absolute project beats, not clip offsets; levels interpolate from unity at beat zero unless set there, and the last value holds. Expression multiplies existing volume. On CC1-mapped banks dynamics replaces CC1 for that line; per-note dynamics takes precedence. Up to 32 unique voices, 256 distinct points per lane, gain 0–1. Inserting track time holds the boundary value during the gap. Moving an individual clip does not move track automation. These curves do not synthesize per-voice CC messages for external plugins.

Example: save as keys.sfz alongside soft.wav and hard.flac:

```sfz
<group> lokey=C3 hikey=C5 pitch_keycenter=C4
<region> hivel=79 sample=soft.wav
<region> lovel=80 sample=hard.flac
```

A supported instrument needs no descriptor. Its playable presets appear under **Custom sources**. To supply a category, import a descriptor like this:

```json
{"schema":"reidom-source/v1","file":"My Keys.sf2","tag":"piano"}
```

See [the descriptor schema](../contracts/sound-source.v1.schema.json). `file` is a sibling filename, never a path or URL. The optional bank-level tag is only for browsing: `piano`, `guitar`, `bass`, `strings`, `brass`, `woodwinds`, `drums`, and `synth` are built-in categories. Unknown tags remain searchable under **Custom sources**. Neither tags nor filenames change how notes are played. Sample mapping, velocity layers, and preset names come from the bank.

## Project references

A MIDI track has `type: "midi"`; piano, kit and violin are sounds, not track subclasses. A local SF2 track uses the existing `instrument_ref: "soundfont"` binding and `soundfont: {"pack_id":"local.<lowercase SHA-256 of the SF2 bytes>","preset":0}`. The preset number is bank × 128 + program. No absolute path or sample bytes go in this reference. Changing only the tag preserves the ID. For converted banks the filename can affect preset names and IDs. Share the same library bytes, subject to the applicable license. Existing embedded WAV/SF2 tracks, legacy `kind:"instrument"`, and installed FreePats pack references continue to load. Audio clips and VST3 plug-ins are separate from this sample format. See [VST3 track instruments](vst3-instruments.md).

Import copies the bank to the chosen library. Reimporting the same bytes updates one library entry, not every project. **Configuration → Sound library folder…** selects a directory without moving or deleting the previous one. If a project cannot resolve a bank, it retains the reference and uses the starter piano with a missing-source indication. Reimport the original and reopen the project. Acquisition and license compliance are up to the user; the MCP never downloads sounds. With the user’s permission, call `import_sound_source` with the absolute local `path` of a supported instrument or descriptor. The receipt contains `id`, `family`, `count` and `presets` (numeric `id` and `name`). Importing alone never assigns a track or edits a project.

## Built-in sounds

The offline library includes solo violin (sustain, spiccato, pizzicato), viola and cello sections, solo contrabass, trumpet, horn, tenor trombone, tuba, concert flute, piccolo, clarinet, oboe, bassoon, a standalone snare, and timpani. The sources and build recipe are documented in [ASSETS.md](../engine/assets/starter/ASSETS.md). Dizi, xiao, and premium orchestral articulations are not included.

The offline pop/band presets are Wurlitzer EP200 electric piano, Martin HD28 steel-string acoustic guitar, and FSBS clean electric guitar. They appear under Pianos or Guitars and do not require optional downloads. Opening an existing project does not replace the original instrument.
