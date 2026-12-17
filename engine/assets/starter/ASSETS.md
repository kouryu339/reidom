# Reidom Starter v2

This offline SoundFont is a compact derivative, not the original FreePats banks.
Reidom folds stereo pairs to mono, retains the melodic key maps (extending
the edge zones), both piano dynamics and piano sustain loops. Melodic samples
are low-pass filtered to 22.05 kHz, with non-looping tails capped at five seconds.
MuldjordKit is mapped to GM percussion keys at 44.1 kHz using four velocity
ranges, sharing samples where the source does. GM 75 is a synthesized clave.

| Instrument | Upstream recordings and bank | License |
|---|---|---|
| Upright Piano KW (full, 2022-02-21) | [Gonzalo and Roberto / FreePats](https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html) | CC0 1.0 |
| Spanish classical guitar (2019-06-18) | [Roberto / FreePats](https://freepats.zenvoid.org/Guitar/acoustic-guitar.html) | CC0 1.0 |
| FingerBassYR (2019-09-30) | [Andrea Biasior / FreePats](https://freepats.zenvoid.org/ElectricGuitar/clean-electric-bass.html) | CC0 1.0 |
| MuldjordKit (2020-10-18) | [Lars Muldjord, SF2 adaptation by Roberto / FreePats](https://freepats.zenvoid.org/Percussion/acoustic-drum-kit.html) | CC BY 4.0 |

[CC0 terms](https://creativecommons.org/publicdomain/zero/1.0/) · [CC BY 4.0 terms](https://creativecommons.org/licenses/by/4.0/).
The Apache license on the application does not replace these asset terms.
Rebuild with `python scripts/build-starter-bank.py EXTRACTED_SOURCE_DIR engine/assets/starter/starter.sf2`.

SHA-256: `7d44d9950f158a322319f7155b58bb83b245a57530d131d72c61efd1efef0061`.

## Reidom Orchestra

`orchestra.sf2` is a separate offline bank derived from [VSCO 2 Community Edition](https://versilian-studios.com/vsco-community/) by Versilian Studios / Sam Gossner and contributors including Ivy Audio / Simon Dalzell. The [pinned source](https://github.com/sgossner/VSCO-2-CE/tree/28092772094b2d9f1148d84cea97f4545b8c687d) is [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).

The bank preserves the published SFZ key maps and velocity splits, keeps the first round-robin take, converts the selected recordings to 22.05 kHz mono PCM, and adds crossfaded loops for held notes. It does not implement the full SFZ engine, dynamic crossfades, or legato transitions. Original starter presets are unaffected.

Rebuild with Python and FFmpeg: `python scripts/build-sampled-bank.py --bank orchestra engine/assets/starter/orchestra.sf2`. The build verifies all selected upstream files against the pinned Git tree. `contracts/orchestra-instruments.json` is the common preset catalog used by the engine, AI project schema, and track selector.

SF2 size: 28,742,370 bytes. SHA-256: `17d43a1f33059052b84be96d25c8658a73af726ef9f641f889af8fe1078b15bc`.

## Reidom Band

| Instrument | Recordings and mapping | License |
|---|---|---|
| Wurlitzer EP200 | [Greg Sullivan, SFZ mapping by kinwie](https://github.com/sfzinstruments/GregSullivan.E-Pianos/tree/8c3e581acda3594b553948ff0222d4f84a698376) | [CC BY 3.0 Unported](https://creativecommons.org/licenses/by/3.0/) |
| Martin HD28 Vintage Series steel-string acoustic | [Jeff Learman, Discord SFZ GM Bank](https://github.com/sfzinstruments/Discord-SFZ-GM-Bank/tree/7a9c478fe331f94f246d33332f0adedb25bbbe27) | CC0 1.0 |
| FSBS clean electric guitar, bridge pickup | [FreePats](https://github.com/freepats/electric-guitar-FSBS-clean/tree/192cf0d9bf2c4ba6ead8e3524ba3f78818e4fe91) | CC0 1.0 |

Modified for Reidom: use the upstream note ranges and velocity splits; downmix to mono, resample to 22.05 kHz, and use up to three seconds per sample with a short fade instead of indefinite looping. Four mapped Wurlitzer velocity ranges are retained. Both guitars use a compact single-layer preset. The Apache application license does not replace the sample licenses above.

Rebuild: `python scripts/build-sampled-bank.py --bank band engine/assets/starter/band.sf2`. SF2 size: 7,083,902 bytes. SHA-256: `9eddba324c61db908af0add9b9beb494183b1535997771fe6df6ac12e3098f25`.
