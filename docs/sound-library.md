# Local sound sources

Use **Configuration → Import local sound source…** and then **Add track → Instrument library** or **Change sound**. Select a file directly or choose its sibling `.reidom-source.json` descriptor. Local banks are copied or converted to PCM SF2 during import. They do not require the original sample folder during playback.

| Input | What is imported |
| --- | --- |
| SF2 / SF3 | Existing PCM SF2 support; SF3 with individually Vorbis-compressed samples, not mixed compression. |
| SFZ | Basic control/default_path, global, master, group and region mappings; keys (C4 = 60), velocity ranges, tuning, attenuation, attack, release, explicit forward loops, nested includes and first/legato layers. No round robin, keyswitches, controllers or release-triggered samples. |
| Decent Sampler | Basic groups and sample assignments from .dspreset or a ZIP .dslibrary with one preset. Extract multiple presets and select one manually. |
| Bitwig .multisample | ZIP with multisample.xml at its root; basic key, velocity, gain, tuning and forward loop mapping. |
| DLS / GIG | PCM wave pools and simple key/velocity regions. No compressed GIG, dimension switching or DLS articulators. |
| EXS24 | Basic little-endian TBOS/JBOS zone and sample records. Put samples next to the EXS; original absolute paths are not followed. No group logic. |
| WAV / FLAC / AIFF | Single-sample preset rooted at C4. For other pitches use SFZ or the track sample picker. Directly embedded samples and drum pads have a separate 512 KiB / 8 second limit per sample and 2 MiB per project. |
| Kontakt | Load a separately installed Kontakt VST3 and select NKI/NKM inside the plug-in. No native Kontakt parser. |

These are mapping imports, not emulations of sampler engines. Stereo is folded to mono. UI, scripting, effects, envelopes, pan, crossfades and sample offsets may be omitted or approximated. Check the resulting sound before relying on it. Maximum 128 MiB per input and per converted library, 1 MiB per text map, 4096 regions and 24 layers per key per preset. Use relative WAV/FLAC/AIFF paths inside the mapping folder. No URL, parent traversal or external sample links.

SFZ phrasing:

- Put `#include "parts/strings.sfz"` on its own line. Each include resolves from the including file; samples resolve from the main mapping and its `default_path`. Use local .sfz, .sfzh, .inc or .txt files without parent traversal. Limits including the main file: 16 levels, 256 file reads, 1 MiB of mapping text.
- Use `trigger=first` for detached attacks and `trigger=legato` for overlapping notes on the same channel. A release tail alone does not trigger legato. The default `trigger=attack` plays in both cases. Legato requires separate regions if the sound should change.
- `ampeg_release=0.12` fades out over 120 ms after note-off (0–100 seconds, subject to available sample data and render tail). It does not trigger a separate sample or change MIDI note lengths. Reimport the original mapping and select the new bank to replace an earlier flattened version.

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
