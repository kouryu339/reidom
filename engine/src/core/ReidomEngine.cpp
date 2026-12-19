#include "ReidomEngine.h"
#include "TimelineMap.h"
#include "../audio/LocalSources.h"
#include "../audio/AudioReview.h"

#include <algorithm>
#include "../audio/OfflineRenderer.h"
#include "../audio/NoteSchedule.h"
#include <cmath>
#include <limits>
#include <set>
#include <utility>

#include "../audio/DeviceSettings.h"
#include "../protocol/JsonUtils.h"

namespace reidom::engine {

ReidomEngine::ReidomEngine() {
    project_ = ProjectState{};
    rebuildAudioSnapshot();
    if (juce::SystemStats::getEnvironmentVariable("REIDOM_OFFLINE", "")=="1") return;
    realtimeEnabled_=true;
    audioError_ = audioDeviceManager_.initialiseWithDefaultDevices(0, 2);
    audioDeviceManager_.addAudioCallback(this);
    audioDeviceManager_.addMidiInputDeviceCallback({}, this);
    for (const auto& device : juce::MidiInput::getAvailableDevices())
        audioDeviceManager_.setMidiInputDeviceEnabled(device.identifier, true);
}

ReidomEngine::~ReidomEngine() {
    readAheadWorker_.request_stop();
    readAheadWake_.signal();
    audioDeviceManager_.removeMidiInputDeviceCallback({}, this);
    audioDeviceManager_.removeAudioCallback(this);
    audioDeviceManager_.closeAudioDevice();
}

juce::var ReidomEngine::handle(const juce::var& request) {
    const auto method = stringProperty(request, "method");
    if (method=="document.audio_review" || method=="agent.audio_review") {
        if (method=="agent.audio_review" && !authorizedAgent(request))
            return error("connection_inactive","The MCP connection is not authorized");
        try {return ok(audio::reviewAudio(request));}
        catch(const juce::String& message) {return error("invalid_review_audio",message);}
        catch(const std::exception& e) {return error("audio_review_failed",juce::String::fromUTF8(e.what()));}
    }
    // Import only consults the immutable agent credential and publishes files.
    // It must never acquire the transport/project mutex while converting PCM.
    if (method == "sources.import" || method == "agent.import_sound_source") {
        if (method == "agent.import_sound_source" && !authorizedAgent(request))
            return error("connection_inactive", "The MCP connection is not authorized");
        try { return ok(reidom::audio::importLocalSource(stringProperty(request,"path"))); }
        catch (const juce::String& message) { return error("invalid_sound_source",message); }
        catch (const std::exception& e) { return error("import_failed",juce::String::fromUTF8(e.what())); }
    }
    std::scoped_lock lock(mutex_);
    std::erase_if(practiceRetired_,[](const auto& v){return v.use_count()==1;});
    std::erase_if(retiredSnapshots_,[](const auto& v){return v.use_count()==1;});
    reapVst3();
    reconcileAudioInterruption();
    if (method.startsWith("practice.")) return practice(request);
    if (method=="vst3.manage") return manageVst3(request);
    if (method == "audio.telemetry") return audioTelemetry();
    if (method == "transport.state") return transportState();
    if (method == "notes.audition" || method == "instrument.audition") return audition(request);
    if (method == "render.status") return renderStatus(request);
    if (method == "render.cancel") {
        if (renderJob_ && stringProperty(request,"job_id")==renderJob_->id) {
            std::scoped_lock commitLock(renderJob_->commitMutex);
            if (!renderJob_->complete.load()) renderJob_->cancel.store(true);
        }
        return renderStatus(request);
    }
    if (method == "document.publish") {
        try { publishDocument(); return ok(object({{"published", true}})); }
        catch (const juce::String& failure) { return error("publication_failed", failure); }
    }
    if (method == "edit.mode") return editMode(request);
    if (method == "document.get") return ok(document());
    if (method == "document.review") return reviewArrangement(project_,request);
    if (method == "agent.review") return reviewLibraryProject(request);
    if (method == "document.edit") return editDocument(request);
    if (method == "document.create") return createLibraryProject(request);
    if (method == "agent.status") return agentStatus(request);
    if (method == "sources.list") return ok(object({{"sources", reidom::audio::installedSounds()}}));
    if (method == "document.library") return projectLibrary(request);
    const auto source = stringProperty(request, "source", "user");
    const auto writesProject = method == "project.import_midi" || method == "project.import_json" ||
        method == "project.demo" || method == "history.undo" || method == "history.redo";
    if (project_.transport.recording && (writesProject || method == "project.new" || method == "devices.configure"))
        return error("recording_active", "Stop recording before switching projects, history or audio devices");
    if (writesProject && source != "restore" && source != "test" &&
        ((source == "ai") == manualEditing_))
        return error("edit_mode_conflict", manualEditing_ ? "Manual editing: AI writes are blocked" : "Enter manual edit mode first");
    if (method == "engine.health")
        return health();
    if (method == "devices.get")
        return ok(reidom::audio::describeDeviceSettings(audioDeviceManager_, followSystemOutput_, audioError_));
    if (method == "devices.configure")
        return configureDevices(request);
    if (method == "snapshot.get")
        return ok(snapshotBundle());
    if (method == "project.demo") {
        ++editEpoch_;
        project_ = demoProject();
        clearProjectHistory();
        resetTransport();
        rebuildAudioSnapshot();
        return ok(snapshotBundle());
    }
    if (method == "project.new") {
        ++editEpoch_;
        project_ = ProjectState{};
        project_.name = stringProperty(request, "name", "Untitled Song").substring(0, 120);
        project_.transport.tempo = std::clamp(doubleProperty(request, "tempo", 120.0), 20.0, 300.0);
        clearProjectHistory();
        resetTransport();
        rebuildAudioSnapshot();
        return ok(snapshotBundle());
    }
    if (method == "project.import_midi")
        return importMidi(request);
    if (method == "project.export_midi")
        return exportMidi();
    if (method == "project.export_json")
        return exportProject();
    if (method == "project.import_json")
        return importProject(request);
    if (method == "project.render_wav")
        return renderWav(request);
    if (method == "command.apply")
        return applyCommand(property(request, "command"));
    if (method == "history.undo")
        return undo();
    if (method == "history.redo")
        return redo();
    if (method == "history.get")
        return ok(commandLog());
    if (method == "engine.shutdown") {
        shouldStop_.store(true);
        return ok(object({{"shutdown", true}}));
    }
    return error("unknown_method", "Unknown engine method: " + method);
}

bool ReidomEngine::shouldStop() const { return shouldStop_.load(); }

bool ReidomEngine::selfTest() {
    const auto clock = TimelineMap::create({{0,120},{8,60},{14,180}}, {{0,4,4},{8,6,8},{14,7,8}});
    if (!clock || clock->secondsAt(11) != 7 || clock->beatAtSeconds(7) != 11 ||
        clock->positionAt(14).bar != 5 || clock->beatAtPosition({4,6,1}) != 13.5 ||
        std::abs(clock->secondsBetween(7,9) - 1.5) > 1e-9 ||
        TimelineMap::create({{0,120}}, {{0,4,4},{6,3,4}}).has_value())
        return false;
    if (voiceForInstrument("piano", "drums") != BuiltinVoice::piano ||
        voiceForInstrument("warm-pad", "bass") != BuiltinVoice::pad ||
        voiceForInstrument("electric-bass", "harmony") != BuiltinVoice::bass)
        return false;
    std::vector<RenderNote> schedule(10000);
    std::vector<double> ends;
    for(std::size_t i=0;i<schedule.size();++i) {
        schedule[i].startBeat=static_cast<double>(i);schedule[i].endBeat=i+0.1;
        ends.push_back(schedule[i].endBeat);
    }
    if(reidom::audio::noteWindow(schedule,ends,5000.01,5000.09)!=std::pair<std::size_t,std::size_t>{5000,5001})return false;
    if(reidom::audio::noteWindow(schedule,ends,5000.2,5000.3)!=std::pair<std::size_t,std::size_t>{5001,5001})return false;
    manualEditing_ = true;
    const auto demo = handle(object({{"method", "project.demo"}}));
    if (!boolProperty(demo, "ok"))
        return false;
    const auto trackId = project_.tracks.front().id;
    const auto selectionRevision = project_.revision;
    const auto selectionCommand = object({
        {"schema", "reidom-command/v2"},
        {"command_id", "self-test-track-selection"},
        {"idempotency_key", "self-test-track-selection"},
        {"project_id", project_.id},
        {"base_revision", selectionRevision},
        {"source", "system"},
        {"type", "selection.set"},
        {"payload", object({{"track_ids", array({trackId})}, {"note_ids", array({})}, {"clip_ids", array({})}})},
        {"reason", "Verify engine-owned track selection"},
        {"preview", false},
    });
    const auto selected = handle(object({{"method", "command.apply"}, {"command", selectionCommand}}));
    if (!boolProperty(selected, "ok") || project_.selectedTrackIds != std::vector<juce::String>{trackId})
        return false;
    const auto revision = project_.revision;
    const auto noteId = project_.clips.front().notes.front().id;
    const auto command = object({
        {"schema", "reidom-command/v2"},
        {"command_id", "self-test-transpose"},
        {"idempotency_key", "self-test-transpose"},
        {"project_id", project_.id},
        {"base_revision", revision},
        {"source", "system"},
        {"type", "notes.transpose"},
        {"payload", object({{"note_ids", array({noteId})}, {"semitones", 1}})},
        {"reason", "Verify transpose and undo"},
        {"preview", false},
    });
    const auto applied = handle(object({{"method", "command.apply"}, {"command", command}}));
    if (!boolProperty(applied, "ok") || project_.revision != revision + 1)
        return false;
    const auto undone = handle(object({{"method", "history.undo"}}));
    if (!boolProperty(undone, "ok") || project_.revision != revision + 2)
        return false;

    const auto applyTestCommand = [&](const juce::String& id, const juce::String& type,
                                      const juce::var& payload) {
        return handle(object({
            {"method", "command.apply"},
            {"command", object({
                {"schema", "reidom-command/v2"}, {"command_id", id},
                {"idempotency_key", id}, {"project_id", project_.id},
                {"base_revision", project_.revision}, {"source", "system"},
                {"type", type}, {"payload", payload},
                {"reason", "Engine self test"}, {"preview", false},
            })},
        }));
    };
    if (!boolProperty(applyTestCommand("self-test-arm", "routes.set_state",
            object({{"track_id", trackId}, {"state", object({{"arm", true}, {"monitor", true}})}})), "ok"))
        return false;
    const auto notesBeforeRecording = project_.clips.front().notes.size();
    const auto practiceRequest=[&](const juce::String& method) {
        return handle(object({{"method",method},{"session","self-test"}}));
    };
    if (!boolProperty(practiceRequest("practice.begin"),"ok") ||
        !boolProperty(practiceRequest("practice.midi_start"),"ok")) return false;
    handleIncomingMidiMessage(nullptr,juce::MidiMessage::noteOn(2,69,static_cast<juce::uint8>(103)));
    if (!practiceHeld_.load() || practiceHeld_.load()->size()!=1 || !liveMidiNotes_.load()->empty()) return false;
    handleIncomingMidiMessage(nullptr,juce::MidiMessage::noteOff(2,69));
    auto events=property(property(practiceRequest("practice.midi_read"),"result"),"events");
    if (events.size()!=2 || intProperty(events[0],"velocity")!=103 || intProperty(events[1],"velocity")!=0 ||
        intProperty(events[0],"id")!=intProperty(events[1],"id") || intProperty(events[0],"channel")!=2 ||
        !boolProperty(practiceRequest("practice.midi_end"),"ok") || !boolProperty(practiceRequest("practice.close"),"ok")) return false;
    if (!boolProperty(applyTestCommand("self-test-record-start", "transport.set_state",
            object({{"recording", true}, {"playing", true}})), "ok"))
        return false;
    playheadBeats_.store(2.0);
    handleIncomingMidiMessage(nullptr, juce::MidiMessage::noteOn(1, 65, static_cast<juce::uint8>(100)));
    playheadBeats_.store(3.0);
    handleIncomingMidiMessage(nullptr, juce::MidiMessage::noteOff(1, 65));
    handle(object({{"method", "snapshot.get"}}));
    if (project_.clips.front().notes.size() != notesBeforeRecording)
        return false;
    if (!boolProperty(applyTestCommand("self-test-record-stop", "transport.panic", object({})), "ok"))
        return false;
    if (project_.clips.front().notes.size() != notesBeforeRecording + 1)
        return false;
    const auto undoRecording = handle(object({{"method", "history.undo"}}));
    if (!boolProperty(undoRecording, "ok") ||
        project_.clips.front().notes.size() != notesBeforeRecording)
        return false;
    if (!boolProperty(applyTestCommand("self-test-interrupted-start", "transport.set_state",
            object({{"recording", true}, {"playing", true}})), "ok"))
        return false;
    playheadBeats_.store(2.0);
    handleIncomingMidiMessage(nullptr, juce::MidiMessage::noteOn(3, 65, static_cast<juce::uint8>(98)));
    playheadBeats_.store(3.0);
    audioDeviceStopped();
    const auto interrupted = property(handle(object({{"method", "transport.state"}})), "result");
    if (boolProperty(property(interrupted, "transport"), "recording") ||
        doubleProperty(interrupted, "audio_interruption") < 1 ||
        project_.clips.front().notes.size() != notesBeforeRecording + 1 ||
        project_.clips.front().notes.back().channel != 3)
        return false;
    if (!boolProperty(handle(object({{"method", "history.undo"}})), "ok"))
        return false;
    const auto initialClips = project_.clips.size();
    const auto recordOn = [&](const char* key, const juce::String& id, bool silent = false) {
        auto payload = object({{"record_track_id",id},{"playing",true},{"recording",true}});
        if (silent) payload.getDynamicObject()->setProperty("monitor_input",false);
        return boolProperty(applyTestCommand(key, "transport.set_state",
            payload), "ok");
    };
    if (project_.tracks.size()<2 || !recordOn("empty-start",trackId) ||
        !boolProperty(applyTestCommand("empty-stop","transport.panic",object({})),"ok") ||
        project_.clips.size()!=initialClips || !recordOn("overdub-start",trackId,true)) return false;
    playheadBeats_.store(2.0);
    handleIncomingMidiMessage(nullptr,juce::MidiMessage::noteOn(1,66,static_cast<juce::uint8>(95)));
    if (!liveMidiNotes_.load()->empty()) return false;
    playheadBeats_.store(2.5);
    if (!boolProperty(applyTestCommand("seek-take","transport.set_state",object({{"position_beats",500.0}})),"ok") ||
        !recording_.load() || recordOn("bad-target","missing")) return false;
    const auto secondTrack = project_.tracks[1].id;
    if (!recordOn("switch-take",secondTrack)) return false;
    handleIncomingMidiMessage(nullptr,juce::MidiMessage::noteOn(1,67,static_cast<juce::uint8>(95)));
    if (liveMidiNotes_.load()->size()!=1 || liveMidiNotes_.load()->front().trackId!=secondTrack) return false;
    playheadBeats_.store(501.0);
    if (!boolProperty(applyTestCommand("stop-take","transport.panic",object({})),"ok") ||
        !liveMidiNotes_.load()->empty() || project_.clips.size()!=initialClips+1 || project_.clips.back().trackId!=secondTrack ||
        project_.clips.back().notes.size()!=1 || project_.clips.back().notes.front().start!=500.0 ||
        project_.clips.front().notes.size()!=notesBeforeRecording+1 ||
        project_.clips.front().notes.back().duration!=0.5 ||
        !boolProperty(handle(object({{"method","history.undo"}})),"ok") ||
        project_.clips.size()!=initialClips || project_.clips.front().notes.size()!=notesBeforeRecording) return false;
    const auto clipId = project_.clips.front().id;
    if (!boolProperty(applyTestCommand("self-test-clip-rename", "clips.rename",
            object({{"clip_ids", array({clipId})}, {"name", "Renamed Clip"}})), "ok") ||
        project_.clips.front().name != "Renamed Clip")
        return false;
    if (!boolProperty(applyTestCommand("self-test-clip-properties", "clips.set_properties",
            object({{"clip_ids", array({clipId})}, {"name", "Edited Clip"},
                    {"start_beats", 1.0}, {"duration_beats", 2.0}})), "ok") ||
        project_.clips.front().name != "Edited Clip" || project_.clips.front().start != 1.0 ||
        project_.clips.front().duration != 2.0)
        return false;
    if (!boolProperty(applyTestCommand("self-test-loop-range", "transport.set_state",
            object({{"loop", true}, {"loop_start_beats", 4.0}, {"loop_end_beats", 8.0}})), "ok") ||
        project_.transport.loopStartBeat != 4.0 || project_.transport.loopEndBeat != 8.0)
        return false;
    if (!boolProperty(applyTestCommand("self-test-track-effect", "effects.set_state",
            object({{"track_id", trackId}, {"effect", "eq"}, {"enabled", true},
                    {"parameters", object({{"low_gain_db", 3.5}, {"mid_gain_db", -1.0},
                                           {"high_gain_db", 2.0}})}})), "ok") ||
        !project_.tracks.front().effects.eqEnabled ||
        std::abs(project_.tracks.front().effects.lowGainDb - 3.5f) > 0.001f)
        return false;
    const auto undoEffect = handle(object({{"method", "history.undo"}}));
    if (!boolProperty(undoEffect, "ok") || project_.tracks.front().effects.eqEnabled)
        return false;
    const auto originalMaster=project_.master;
    if(!boolProperty(applyTestCommand("self-test-master","master.set_state",object({{"volume",0.4},{"mute",true}})),"ok") || project_.master.volume!=0.4 || !project_.master.mute)return false;
    if(!boolProperty(handle(object({{"method","history.undo"}})),"ok") || project_.master.volume!=originalMaster.volume || project_.master.mute!=originalMaster.mute)return false;
    // Controllers precede note-on at the same frame, and restore on backward seeks.
    {
        namespace v=audio::vst3;
        v::Automation automation;
        automation.add(0,v::expression,0,72);
        automation.add(0,v::expression,.001,95);
        automation.add(1,v::bend,0,8192);
        automation.prepare();
        auto gate=std::make_unique<v::NoteGate>();
        v::MidiBlock block;
        for(int frame=0;frame<4;++frame) {
            gate->automate(automation,frame==3?0.:frame*.0005);
            gate->sample(block,frame);
        }
        if(block.controlCount!=5 || block.controls[2].value!=95 || block.controls[2].frame!=2 ||
            block.controls[3].value!=72 || block.controls[3].frame!=3) return false;
    }
    // Verify the shared realtime/WAV note evaluator without depending on an audio device.
    RenderTrack expressive;
    expressive.hasMidi = true;
    expressive.midi[2].pedal = {{0.0, 1.0}, {2.0, 0.0}};
    expressive.midi[2].expression = {{0.0, 0.5}};
    expressive.midi[2].pitch = {{1.5, 2.0}};
    expressive.notes.push_back({1.0, 1.25, 60, 1.0, 0.0, BuiltinVoice::piano, 3, 3.0});
    expressive.notes.push_back({1.0, 1.25, 60, 1.0, 0.0, BuiltinVoice::piano, 1, 3.0});
    reidom::audio::prepareMidiNotes(expressive,*TimelineMap::create({{0,60}},{{0,4,4}}));
    const auto probe = +[](BuiltinVoice, int, double, double, double phase) { return phase; };
    if (expressive.notes[0].endBeat != 2.0 || expressive.notes[1].endBeat != 1.25 ||
        std::abs(reidom::audio::noteSample(expressive, expressive.notes[0], 1.75, 1.75, probe).left - 0.08) > 1e-10)
        return false;
    expressive.gainFades = {{1.0, 2.0, false}};
    if (reidom::audio::gainAt(expressive.gainFades, 0.5) != 1.0 ||
        reidom::audio::gainAt(expressive.gainFades, 1.5) != 0.5 ||
        reidom::audio::gainAt(expressive.gainFades, 2.0) != 1.0)
        return false;
    const auto devices = handle(object({{"method", "devices.get"}}));
    return boolProperty(devices, "ok") &&
        stringProperty(property(devices, "result"), "schema") == "reidom-device-settings/v1";
}

juce::var ReidomEngine::health() const {
    auto deviceName = juce::String("unavailable");
    if (auto* device = audioDeviceManager_.getCurrentAudioDevice())
        deviceName = device->getName();
    std::vector<juce::var> midiInputs;
    for (const auto& device : juce::MidiInput::getAvailableDevices())
        if (audioDeviceManager_.isMidiInputDeviceEnabled(device.identifier)) midiInputs.push_back(device.name);
    return ok(object({
        {"schema", "reidom-engine-health/v1"},
        {"engine", "juce"},
        {"juce_version", juce::SystemStats::getJUCEVersion()},
        {"audio_device", deviceName},
        {"audio_error", audioError_},
        {"midi_inputs", array(midiInputs)},
        {"source_revision", project_.revision},
    }));
}

juce::var ReidomEngine::configureDevices(const juce::var& request) {
    const auto output = stringProperty(request, "output_device");
    const auto follow = boolProperty(request, "follow_system_output", output.isEmpty());
    const auto failure = switchAudioOutput(output, follow,
        doubleProperty(request, "sample_rate"),
        intProperty(request, "buffer_size"));
    if (failure)
        return error("device_configuration_failed", *failure);
    followSystemOutput_ = follow;
    reidom::audio::configureMidiInputs(audioDeviceManager_, stringArrayProperty(request, "midi_input_ids"));
    return ok(reidom::audio::describeDeviceSettings(audioDeviceManager_, followSystemOutput_, audioError_));
}

std::optional<juce::String> ReidomEngine::switchAudioOutput(const juce::String& output, bool follow, double rate, int buffer) {
    const auto failure = reidom::audio::updateAudioOutput(audioDeviceManager_, output, follow, plannedOutputSwitch_, rate, buffer);
    auto* device = audioDeviceManager_.getCurrentAudioDevice();
    const bool ready = device && device->isPlaying();
    if (!ready && playing_.load()) {
        audioInterrupted_.store(true);
        reconcileAudioInterruption();
    }
    if (follow || !ready)
        audioError_ = failure.value_or(juce::String{});
    else if (!failure)
        audioError_.clear();
    return failure;
}

void ReidomEngine::pollSystemAudioOutput() {
    std::scoped_lock lock(mutex_);
    if (followSystemOutput_ && !project_.transport.recording)
        switchAudioOutput({}, true);
}

juce::var ReidomEngine::undo() {
    if (undo_.empty() || undo_.back().id != project_.id)
        return error("nothing_to_undo", "No project command to undo");
    redo_.push_back(project_);
    const auto nextRevision = project_.revision + 1;
    project_ = undo_.back();
    project_.revision = nextRevision;
    undo_.pop_back();
    resetTransport();
    rebuildAudioSnapshot();
    log_.push_back({newId("undo"), {}, "user", "history.undo", {}, nextRevision - 1, nextRevision});
    return ok(snapshotBundle());
}

juce::var ReidomEngine::redo() {
    if (redo_.empty() || redo_.back().id != project_.id)
        return error("nothing_to_redo", "No project command to redo");
    undo_.push_back(project_);
    const auto nextRevision = project_.revision + 1;
    project_ = redo_.back();
    project_.revision = nextRevision;
    redo_.pop_back();
    resetTransport();
    rebuildAudioSnapshot();
    log_.push_back({newId("redo"), {}, "user", "history.redo", {}, nextRevision - 1, nextRevision});
    return ok(snapshotBundle());
}

juce::var ReidomEngine::snapshotBundle() const {
    const auto selection = selectionVar();
    const auto project = projectVar(selection);
    const auto revision = project_.revision;
    return object({
        {"schema", "reidom-snapshot-bundle/v2"},
        {"snapshot_id", project_.id + ":" + juce::String(revision)},
        {"project_id", project_.id},
        {"source_revision", revision},
        {"source", object({{"owner", "juce-engine"}, {"implementation", "juce-9.0.0"}})},
        {"project_snapshot", object({
            {"schema", "reidom-project-snapshot/v2"},
            {"project_id", project_.id},
            {"name", project_.name},
            {"source_revision", revision},
            {"project", project},
            {"selection", selection},
            {"history", historyVar()},
        })},
        {"ui_snapshot", object({
            {"schema", "reidom-ui-snapshot/v2"},
            {"project_id", project_.id},
            {"source_revision", revision},
            {"project", project},
            {"selection", selection},
            {"history", historyVar()},
            {"capabilities", object({
                {"midi_import_export", true},
                {"midi_command_tools", true},
                {"command_log", true},
                {"undo_redo", true},
                {"audio_device", true},
                {"real_transport", true},
                {"project_persistence", true},
                {"wav_render", true},
                {"midi_input_recording", true},
                {"builtin_track_effects", true},
                {"song_structure",true}, {"note_audition",true}, {"audio_meters",true},
                {"streaming_wav_export",true}, {"midi_expression_playback",true},
                {"master_output",true}, {"lightweight_transport",true},
                {"plugin_hosting", false},
            })},
        })},
    });
}

}  // namespace reidom::engine
