# Local sound sources

Use **Configuration → Import local sound source…**. Choose a PCM SoundFont 2 bank (up to 128 MiB), or a `.reidom-source.json` descriptor beside the bank. Then use **Add track** or **Change sound** and choose a preset. Each MIDI track can use a different preset from the same bank.

A raw SF2 needs no descriptor. Its playable presets appear under **Custom sources**. To supply a category, import a descriptor like this:

```json
{"schema":"reidom-source/v1","file":"My Keys.sf2","tag":"piano"}
```

See [the descriptor schema](../contracts/sound-source.v1.schema.json). `file` is a sibling filename, never a path or URL. The optional bank-level tag is only for browsing: `piano`, `guitar`, `bass`, `strings`, `brass`, `woodwinds`, `drums`, and `synth` are built-in categories. Unknown tags remain searchable under **Custom sources**. Neither tags nor filenames change how notes are played. Sample mapping, velocity layers, and preset names come from the bank.

## Project references

A MIDI track has `type: "midi"`; piano, kit and violin are sounds, not track subclasses. A local SF2 track uses the existing `instrument_ref: "soundfont"` binding and `soundfont: {"pack_id":"local.<lowercase SHA-256 of the SF2 bytes>","preset":0}`. The preset number is bank × 128 + program. No absolute path or sample bytes go in this reference. Changing the tag or renaming the file does not change its ID. Sharing the project requires the recipient to import the same SF2. Existing embedded WAV/SF2 tracks, legacy `kind:"instrument"`, and installed FreePats pack references continue to load. Audio clips and VST3 plug-ins are separate from this sample format. See [VST3 track instruments](vst3-instruments.md).

Import copies the bank to the chosen library. Reimporting the same bytes updates one library entry, not every project. **Configuration → Sound library folder…** selects a directory without moving or deleting the previous one. If a project cannot resolve a bank, it retains the reference and uses the starter piano with a missing-source indication. Reimport the original and reopen the project. Acquisition and license compliance are up to the user; the MCP never downloads sounds. With the user’s permission, call `import_sound_source` with the absolute local `path` of an SF2 or descriptor. The receipt contains `id`, `family`, `count` and `presets` (numeric `id` and `name`). Importing alone never assigns a track or edits a project.

## Built-in sounds

The offline library includes solo violin (sustain, spiccato, pizzicato), viola and cello sections, solo contrabass, trumpet, horn, tenor trombone, tuba, concert flute, piccolo, clarinet, oboe, bassoon, a standalone snare, and timpani. The sources and build recipe are documented in [ASSETS.md](../engine/assets/starter/ASSETS.md). Dizi, xiao, and premium orchestral articulations are not included.

The offline pop/band presets are Wurlitzer EP200 electric piano, Martin HD28 steel-string acoustic guitar, and FSBS clean electric guitar. They appear under Pianos or Guitars and do not require optional downloads. Opening an existing project does not replace the original instrument.
