# VST3 track instruments

Enter Manual Edit, open a MIDI track's **Sound** panel, and select **VST3 instrument source → Add instrument…**. Pick a trusted local VST3 file or bundle. Select its instrument class and connect it. The track's notes, volume, pan and insert effect remain separate; attaching the instrument does not remove notes or overwrite the built-in/SF2 source.

- Edit the plug-in in its own window and use **Save plug-in settings** to capture its state in the project. **Use fallback source** bypasses the instrument and lets the previous source play.
- The project stores the VST3 class and plug-in state, not the local binary path. On reopening a project, reconnect the plug-in from the native picker. If the requested instrument isn't connected, the track is silent until you connect it or explicitly switch to the fallback. WAV export fails rather than quietly substituting another sound.
- Mono and stereo-output VST3 instruments receive MIDI note-on and note-off from the arrangement, keyboard monitoring and note preview. Instruments and effects use an isolated process. Up to eight VST3 slots per project in total. Multi-output routing, CC/aftertouch/pitch bend for VST3 instruments, plug-in automation and automatic plug-in discovery aren't included. Only load plug-ins you trust; process isolation provides crash containment, not a security sandbox.

To verify the engine, build with `scripts/build-juce-engine.ps1 -TestVst3`. Point `REIDOM_VST3_TEST_BUNDLE` at **Reidom Gain Fixture.vst3** and `REIDOM_VST3_INSTRUMENT_BUNDLE` at **Reidom MIDI Fixture.vst3**, then run `node scripts/test-vst3-live.mjs`.
