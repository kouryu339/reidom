#pragma once

#include <juce_core/juce_core.h>

#include <cstddef>
#include <cstdint>
#include <vector>

#include "../audio/TrackEffects.h"
#include "../audio/MixBus.h"
#include <map>
#include "../audio/MidiPlayback.h"
#include "../audio/NotePerformance.h"
#include "../audio/TrackGainFades.h"
#include "../audio/TrackGainPoints.h"
#include "../audio/SamplerSound.h"
#include "../audio/SoundFont.h"
#include "../audio/Vst3Live.h"
#include "TimelineMap.h"
#include "../protocol/JsonUtils.h"

namespace reidom::engine {

inline constexpr std::size_t kMaxRealtimeTracks = 64;

struct Note {
    juce::String id;
    int pitch = 60;
    // All stored times use quarter-note beats, irrespective of the time signature.
    double start = 0.0;
    double duration = 1.0;
    int velocity = 90;
    int channel = 1;
    reidom::audio::PerformancePtr performance{};
    juce::String splitId{};
};

struct VoiceCurve {
    juce::String id;
    std::vector<audio::TrackGainPoint> expression, dynamics;
};
struct VoicePlan {
    bool monophonic=false;
    std::vector<VoiceCurve> curves;
};

struct Clip {
    juce::String id;
    juce::String trackId;
    juce::String name;
    double start = 0.0;
    double duration = 4.0;
    std::vector<Note> notes;
};

struct Track {
    juce::String id;
    juce::String name;
    reidom::audio::Routing routing;
    VoicePlan voices;
    std::map<juce::String,int> switches;
    juce::String role = "unknown";
    juce::String instrument = "midi";
    reidom::audio::SamplerSound sampler;
    reidom::audio::DrumSamples drumSamples;
    reidom::audio::SoundFont soundFont;
    reidom::audio::Vst3Slot vst3, vst3Instrument;
    juce::String color = "#6c7a91";
    bool mute = false;
    bool solo = false;
    bool arm = false;
    bool monitor = false;
    double volume = 0.85;
    double pan = 0.0;
    reidom::audio::TrackEffectSettings effects;
    juce::var midiEvents = juce::var(juce::Array<juce::var>{});
    std::vector<reidom::audio::TrackGainFade> gainFades;
    std::vector<reidom::audio::TrackGainPoint> gainPoints;
};

struct Transport {
    juce::String position = "001.1.1";
    double tempo = 120.0;
    bool loop = false;
    bool punch = false;
    bool metronome = true;
    bool sync = false;
    bool playing = false;
    bool recording = false;
    double loopStartBeat = 0.0;
    double loopEndBeat = 0.0;
};

struct ProjectState {
    struct Master { double volume = 1.0; bool mute = false; reidom::audio::BusSettings bus; };
    juce::String id = newId("project");
    juce::String name = "Untitled MIDI";
    int64_t revision = 0;
    juce::String keySignature = "unknown";
    int numerator = 4;
    int denominator = 4;
    std::vector<TempoChange> tempoChanges;
    std::vector<MeterChange> meterChanges;
    juce::var sections = juce::var(juce::Array<juce::var>{});
    juce::var markers = juce::var(juce::Array<juce::var>{});
    juce::var chords = juce::var(juce::Array<juce::var>{});
    Transport transport;
    Master master;
    std::vector<Track> tracks;
    std::vector<Clip> clips;
    std::vector<juce::String> selectedTrackIds;
    std::vector<juce::String> selectedNoteIds;
    std::vector<juce::String> selectedClipIds;
    double selectionStartBeat = 0.0;
    double selectionEndBeat = 0.0;
};

struct CommandRecord {
    juce::String id;
    juce::String idempotencyKey;
    juce::String source;
    juce::String type;
    juce::String reason;
    int64_t baseRevision = 0;
    int64_t resultRevision = 0;
};

enum class BuiltinVoice {
    piano,
    lead,
    guitar,
    bass,
    pad,
    drums,
};

struct RenderNote {
    double startBeat = 0.0;
    double endBeat = 0.0;
    int pitch = 60;
    double gain = 0.5;
    double pan = 0.0;
    BuiltinVoice voice = BuiltinVoice::piano;
    int channel = 1;
    double clipEndBeat = 0.0;
    double phaseIntegral = 0.0;
    double startSeconds = 0.0, endSeconds = 0.0;
    int velocity = 90;
    reidom::audio::PerformancePtr performance{};
    reidom::audio::Gesture gesture{};
    juce::String sourceClip;
    bool legatoTrigger=false;
    reidom::audio::LayerState layer;
    double releaseSeconds=0;
    double audibleEndBeat=0;
    uint32_t layerMask=UINT32_MAX;
    int curveIndex=-1;
    double cutoffSeconds=-1;
};

struct RenderTrack {
    reidom::audio::Routing routing;
    VoicePlan voices;
    juce::String id;
    bool audible = true;
    reidom::audio::TrackEffectSettings effects;
    std::vector<RenderNote> notes;
    std::vector<double> noteEndPrefix;
    reidom::audio::MidiPlayback midi;
    reidom::audio::vst3::Automation automation;
    bool dynamicLayers=false;
    double transition=.085;
    bool hasMidi = false;
    std::vector<reidom::audio::TrackGainFade> gainFades;
    std::vector<reidom::audio::TrackGainPoint> gainPoints;
    reidom::audio::SamplerSound sampler;
    reidom::audio::DrumSamples drumSamples;
    reidom::audio::SoundFont soundFont;
    reidom::audio::Vst3Slot vst3, vst3Instrument;
    std::shared_ptr<reidom::audio::Vst3Live> insert, instrument;
    double volume = 0.85, pan = 0.0;
};

struct AudioSnapshot {
    uint64_t generation = 0;
    double masterGain = 1.0;
    reidom::audio::BusSettings bus;
    double tailSeconds = 0.0;
    TimelineMap timeline;
    double endBeat = 4.0;
    double releaseEndBeat = 0;
    bool loop = false;
    bool metronome = false;
    double loopStartBeat = 0.0;
    double loopEndBeat = 0.0;
    std::vector<RenderTrack> tracks;
    struct RecordTarget {
        juce::String trackId;
        BuiltinVoice voice = BuiltinVoice::piano;
        double gain = 0.7;
        double pan = 0.0;
        bool monitor = false;
    };
    std::vector<RecordTarget> recordTargets;
};

struct ActiveMidiNote {
    juce::String trackId;
    int channel = 1;
    int pitch = 60;
    int velocity = 90;
    double startBeat = 0.0;
    std::uintptr_t source = 0;
};

struct PendingMidiNote {
    juce::String trackId;
    int pitch = 60;
    int velocity = 90;
    double startBeat = 0.0;
    double durationBeats = 0.25;
    int channel = 1;
};

struct LiveMidiNote {
    juce::String trackId;
    int channel = 1;
    int pitch = 60;
    double gain = 0.7;
    double pan = 0.0;
    double startedSeconds = 0.0;
    BuiltinVoice voice = BuiltinVoice::piano;
    std::uintptr_t source = 0;
    int velocity = 90;
    bool legato=false;
    double released=0, silentAt=0;
    reidom::audio::LayerState layer;
};

}  // namespace reidom::engine
