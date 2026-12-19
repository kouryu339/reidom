#pragma once

#include <juce_audio_basics/juce_audio_basics.h>
#include <juce_audio_devices/juce_audio_devices.h>
#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_core/juce_core.h>

#include <array>
#include <atomic>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <vector>
#include <thread>

namespace reidom::audio { struct RenderJob; }

#include "EngineTypes.h"
#include "../audio/Loudness.h"
#include "../audio/CallbackLoad.h"

namespace reidom::engine {

class ReidomEngine final : private juce::AudioIODeviceCallback,
                           private juce::MidiInputCallback {
public:
    ReidomEngine();

    ~ReidomEngine() override;

    juce::var handle(const juce::var& request);
    void pollSystemAudioOutput();

    bool shouldStop() const;

    bool selfTest();

private:
    juce::var health() const;
    struct PracticeVoice {
        int pitch,velocity; double start,length; uint64_t id;
        audio::PerformancePtr performance{};
        audio::Gesture gesture{};
        int channel = 1;
        bool legato=false;
        double release=0;
        audio::LayerState layer;
    };
    struct PracticeMix {
        reidom::audio::SoundFont font;
        BuiltinVoice voice=BuiltinVoice::piano;
        std::shared_ptr<reidom::audio::Vst3Live> plugin;
        std::vector<PracticeVoice> notes;
        std::array<std::array<unsigned,128>,16> sequence{};
        double end=0, bpm=120, transition=.085;
        uint64_t reset=0;
    };
    juce::String practiceSession_;
    uint64_t practiceSerial_=0, practiceAudioReset_=0;
    double practiceNextSample_=0; // Audio callback only.
    std::atomic<std::shared_ptr<const PracticeMix>> practiceMix_;
    std::atomic<float> practicePeak_{0};
    std::vector<std::shared_ptr<const PracticeMix>> practiceRetired_;
    void publishPractice(std::shared_ptr<const PracticeMix>);
    juce::var practice(const juce::var&);
    void renderPractice(float* const*,int,int);

    juce::var configureDevices(const juce::var& request);
    std::optional<juce::String> switchAudioOutput(const juce::String& output, bool follow, double rate = 0, int buffer = 0);

    juce::var applyCommand(const juce::var& command);

    std::optional<juce::String> mutate(const juce::String& type, const juce::var& payload);

    std::optional<juce::String> addArrangementTrack(const juce::var& payload);

    std::optional<juce::String> mutateRoute(const juce::var& payload);

    std::optional<juce::String> mutateEffects(const juce::var& payload);

    std::optional<juce::String> mutateTracks(const juce::String& type, const juce::var& payload);
    std::optional<juce::String> setTrackSampler(Track& track, const juce::var& payload, int pad = -1);
    std::optional<juce::String> setTrackSoundFont(Track& track, const juce::var& payload);

    std::optional<juce::String> mutateNotes(const juce::String& type, const juce::var& payload);
    std::optional<juce::String> applyClipNoteTiming(const juce::var& payload);

    std::optional<juce::String> mutateClips(const juce::String& type, const juce::var& payload);
    std::optional<juce::String> moveClips(const juce::var& payload, const std::vector<juce::String>& ids);
    std::optional<juce::String> duplicateSongSection(const juce::var& payload);
    std::optional<juce::String> insertTrackTime(const juce::var& payload);
    std::optional<juce::String> pasteClips(const juce::var& payload);

    juce::var undo();

    juce::var redo();

    juce::var importMidi(const juce::var& request);
    std::optional<juce::String> appendMidiTracks(const juce::var& payload);

    juce::var exportMidi() const;

    juce::var exportProject() const;

    juce::var importProject(const juce::var& request);

    juce::var renderWav(const juce::var& request);
    juce::var renderStatus(const juce::var& request) const;
    std::optional<juce::String> setSongStructure(const juce::var& payload);
    juce::var audition(const juce::var& request);
    juce::var audioTelemetry() const;
    juce::var transportState();
    std::optional<juce::String> setMaster(const juce::var& payload);

    juce::var snapshotBundle() const;

    juce::var projectVar(const juce::var& selection, bool includeSampleData = false) const;

    juce::var selectionVar() const;

    juce::var clipVar(const Clip& clip) const;

    static juce::var noteVar(const Note& note, const juce::String& trackId,
                             const juce::String& clipId);

    juce::var transportVar() const;

    static BuiltinVoice voiceForInstrument(const juce::String& instrument, const juce::String& role);

    void rebuildAudioSnapshot();

    void resetTransport();

    void drainRecordedNotes();

    void finishActiveMidiNotesLocked(double endBeat);
    void queueRecordedNote(const ActiveMidiNote&, double endBeat, double loopLength);
    void reconcileAudioInterruption();

    double beatsFromPosition(const juce::String& position) const;

    juce::String positionFromBeats(double value) const;

    static double oscillator(BuiltinVoice voice, int pitch, double elapsedSeconds, double durationSeconds,
                             double phaseSeconds = -1.0);

    void audioDeviceIOCallbackWithContext(const float* const*, int,
                                          float* const* outputs, int numOutputs,
                                          int numSamples,
                                          const juce::AudioIODeviceCallbackContext&) override;

    void handleIncomingMidiMessage(juce::MidiInput*, const juce::MidiMessage& message) override;

    void audioDeviceAboutToStart(juce::AudioIODevice* device) override;

    void audioDeviceStopped() override;

    juce::var historyVar() const;

    juce::var commandLog() const;


    double projectEnd() const;

    Track* findTrack(const juce::String& id);

    Clip* findClip(const juce::String& id);

    static void assignBool(const juce::var& source, const char* name, bool& destination);

    void pushUndo();
    void clearProjectHistory();

    static juce::String colorForTrack(int index);

    static ProjectState demoProject();

    static juce::var ok(juce::var result);

    static juce::var error(const juce::String& code, const juce::String& message);

private:
    juce::var editState() const;
    juce::var editMode(const juce::var& request);
    juce::var manageVst3(const juce::var&);
    void reconcileVst3();
    void reapVst3();
    void closeVst3Editors();
    std::shared_ptr<reidom::audio::Vst3Live> liveInsert(const Track&, bool instrument = false) const;
    juce::var vst3Status(const Track&, bool includeState, bool instrument = false) const;
    struct InsertBinding {
        juce::String project, track, slot, state;
        std::shared_ptr<reidom::audio::Vst3Live> worker;
    };
    std::vector<InsertBinding> liveInserts_;
    // Keep the last reference off the audio callback; reap on the command thread.
    std::vector<std::shared_ptr<reidom::audio::Vst3Live>> retiredInserts_;
    std::vector<reidom::audio::vst3::Delay> insertDelays_{kMaxRealtimeTracks};
    std::array<juce::int64,kMaxRealtimeTracks> insertDelayOwner_{};
    reidom::audio::vst3::Delay clickDelay_;
    juce::var document() const;
    static juce::var reviewArrangement(const ProjectState&,const juce::var& request);
    juce::var reviewLibraryProject(const juce::var&);
    static juce::var document(const ProjectState&, int64_t epoch, bool manual);
    static juce::var applyDocumentChanges(const ProjectState&, const juce::var&, int64_t epoch, ProjectState& next);
    juce::var editDocument(const juce::var& request);
    void publishDocument() const;
    juce::var projectLibrary(const juce::var& request);
    juce::var editLibraryProject(const juce::var& request);
    juce::var createLibraryProject(const juce::var& request);
    juce::var agentStatus(const juce::var& request);
    bool authorizedAgent(const juce::var& request) const;
    static juce::var decodeProject(const juce::var& value, ProjectState& loaded);
    void activateProject(ProjectState&& loaded);
    juce::var serializeProject(const ProjectState&, juce::var selection, juce::var editing,
                               juce::var transport, bool includeSampleData) const;
    juce::var listLibrary();
    juce::var saveLibrary(juce::var exported, const juce::var& record = {});
    juce::var libraryExport(const ProjectState&, juce::var transport = {}) const;
    bool publishLibraryIndex();
    std::map<juce::String, juce::var> libraryIndex_;
    bool libraryIndexed_ = false;
    juce::int64 libraryGeneration_ = 0;
    const juce::String agentToken_ = juce::SystemStats::getEnvironmentVariable("REIDOM_MCP_TOKEN", "");
    bool manualEditing_ = false;
    int64_t editEpoch_ = 1 + (juce::Random::getSystemRandom().nextInt64() & 0x000fffffffffffffLL);
    juce::String publicationError_;
    mutable std::mutex mutex_;
    ProjectState project_;
    std::vector<ProjectState> undo_;
    std::vector<ProjectState> redo_;
    std::vector<CommandRecord> log_;
    juce::AudioDeviceManager audioDeviceManager_;
    bool followSystemOutput_ = true;
    juce::String audioError_;
    std::mutex midiMutex_;
    std::optional<AudioSnapshot::RecordTarget> recordingTarget_; // written under project and MIDI locks
    struct PracticeKey {
        std::uintptr_t source;
        int channel, pitch, velocity;
        double time;
        uint64_t id;
        bool legato=false;
        double released=0, silentAt=0;
        audio::LayerState layer;
    };
    std::vector<PracticeKey> practiceEvents_; // guarded by midiMutex_
    uint64_t practiceKeyId_=0;
    std::array<std::array<unsigned,128>,16> liveSequence_{}, practiceSequence_{};
    bool practiceOverflow_=false;
    std::atomic<double> practiceLease_{0}, practiceRelease_{0};
    std::atomic<std::shared_ptr<const std::vector<PracticeKey>>> practiceHeld_;
    void resetPracticeMidi();
    juce::var practiceMidi(const juce::String&);
    std::vector<ActiveMidiNote> activeMidiNotes_;
    std::vector<PendingMidiNote> pendingMidiNotes_;
    std::atomic<std::shared_ptr<const std::vector<LiveMidiNote>>> liveMidiNotes_{
        std::make_shared<const std::vector<LiveMidiNote>>()};
    std::atomic<std::shared_ptr<const AudioSnapshot>> audioSnapshot_;
    std::vector<std::shared_ptr<const AudioSnapshot>> retiredSnapshots_;
    void runReadAhead(std::stop_token);
    juce::WaitableEvent readAheadWake_;
    std::atomic<uint64_t> prefetchTouches_{0},prefetchLimits_{0};
    bool realtimeEnabled_=false;
    std::optional<ProjectState> recordingStartState_;
    std::array<reidom::audio::TrackEffectProcessor, kMaxRealtimeTracks> trackEffectProcessors_;
    bool recordedInTake_ = false;
    bool justFinalizedRecording_ = false;
    std::atomic<double> playheadBeats_{0.0};
    std::atomic<double> sampleRate_{44100.0};
    std::atomic_bool playing_{false};
    std::atomic_bool audioInterrupted_{false};
    std::atomic_bool plannedOutputSwitch_{false};
    std::atomic_uint droppedMidiNotes_{0};
    std::uint64_t audioInterruptionCount_ = 0; // Command thread only.
    std::atomic_bool effectsResetRequested_{false};
    std::atomic_bool recording_{false};
    std::atomic_bool shouldStop_{false};
    struct PreviewNote {
        juce::String trackId;
        BuiltinVoice voice;
        int pitch;
        double gain, pan, started, duration;
        int velocity = 90;
        reidom::audio::SoundFont soundFont;
    };
    std::atomic<std::shared_ptr<const PreviewNote>> previewNote_;
    std::array<std::atomic<float>, kMaxRealtimeTracks> trackPeaks_{};
    reidom::audio::MixBus mixBus_;
    bool limiterActive_=false;
    reidom::audio::CallbackLoad callbackLoad_;
    reidom::audio::TruePeak outputDetector_;
    reidom::audio::Loudness loudness_{44100};
    std::atomic<float> momentary_{-160}, truePeak_{0};
    std::atomic<float> masterPeak_{0.0f};
    uint64_t snapshotGeneration_ = 0;
    std::atomic<uint64_t> meterGeneration_{0};
    double tailRemainingSamples_ = 0.0; // Audio callback only.
    std::shared_ptr<reidom::audio::RenderJob> renderJob_;
    std::jthread renderWorker_;
    std::jthread readAheadWorker_;
};

}  // namespace reidom::engine
