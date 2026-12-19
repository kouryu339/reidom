#include "ReidomEngine.h"
#include "NoteEditBounds.h"
#include "NoteTransform.h"
#include "SplitNotes.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <set>
#include <utility>
#include <unordered_set>

#include "../audio/DeviceSettings.h"
#include "../protocol/JsonUtils.h"

namespace reidom::engine {

juce::var ReidomEngine::applyCommand(const juce::var& command) {
    if (stringProperty(command, "schema") != "reidom-command/v2")
        return error("invalid_schema", "Expected reidom-command/v2");
    if (stringProperty(command, "project_id") != project_.id)
        return error("project_mismatch", "Command project_id does not match the active project");
    if (boolProperty(command, "preview"))
        return error("preview_unsupported", "Preview commands are not applied by the engine");
    if (!property(command, "edit_epoch").isVoid() &&
        doubleProperty(command, "edit_epoch", -1) != static_cast<double>(editEpoch_))
        return error("edit_mode_conflict", "Command belongs to an older edit mode");
    const auto idempotencyKey = stringProperty(command, "idempotency_key");
    if (idempotencyKey.isEmpty())
        return error("invalid_idempotency_key", "Command idempotency_key is required");
    const auto duplicate = std::find_if(log_.begin(), log_.end(), [&](const CommandRecord& item) {
        return item.idempotencyKey == idempotencyKey;
    });
    if (duplicate != log_.end())
        return ok(object({
            {"schema", "reidom-command-result/v2"},
            {"accepted", true},
            {"duplicate", true},
            {"command_id", duplicate->id},
            {"base_revision", duplicate->baseRevision},
            {"result_revision", duplicate->resultRevision},
            {"snapshot", snapshotBundle()},
        }));
    const auto baseRevision = static_cast<int64_t>(doubleProperty(command, "base_revision", -1));
    if (baseRevision != project_.revision)
        return error("revision_conflict", "Command base_revision does not match project revision");

    const auto type = stringProperty(command, "type");
    const auto payload = property(command, "payload");
    const auto source = stringProperty(command, "source");
    const auto panic = type == "transport.panic";
    const auto transportCommand = type == "transport.set_state" || panic;
    const auto rawBeat = property(payload,"position_beats");
    if (type == "transport.set_state" && !rawBeat.isVoid()) {
        const auto beat = doubleProperty(payload,"position_beats",-1);
        if ((!rawBeat.isInt() && !rawBeat.isInt64() && !rawBeat.isDouble()) ||
            !std::isfinite(beat) || beat < 0 || beat > 100000)
            return error("invalid_transport_position","Invalid playhead beat");
    }
    const auto transientTransport = type == "transport.set_state" &&
        property(payload, "tempo").isVoid() && property(payload, "bpm").isVoid() &&
        property(payload, "loop").isVoid() && property(payload, "loop_start_beats").isVoid() &&
        property(payload, "loop_end_beats").isVoid() && property(payload, "metronome").isVoid() &&
        property(payload, "punch").isVoid() && property(payload, "sync").isVoid();
    const auto viewing = type == "selection.set" || panic || (transientTransport && !boolProperty(payload,"recording"));
    if (source == "ai")
        return error("use_document_edit", "AI must use the schema-validated document.edit entry point");
    if (!viewing && !manualEditing_)
        return error("edit_mode_conflict", "Enter manual edit mode to change the song");
    justFinalizedRecording_ = false;
    const auto startingRecording = type == "transport.set_state" && !project_.transport.recording &&
        !property(payload, "recording").isVoid() && boolProperty(payload, "recording");
    const auto stopping = transportCommand && (panic ||
        (!property(payload, "playing").isVoid() && !boolProperty(payload, "playing")) ||
        (project_.transport.recording && !property(payload, "recording").isVoid() && !boolProperty(payload, "recording")));
    if (startingRecording && practiceLease_.load()>juce::Time::getMillisecondCounterHiRes())
        return error("practice_active","请先停止试奏室 MIDI 录制");
    const bool targeting = type == "transport.set_state" && !property(payload,"record_track_id").isVoid();
    Track* target = nullptr;
    if (targeting || startingRecording) {
        if (targeting) target = findTrack(stringProperty(payload,"record_track_id"));
        else if (std::ranges::count_if(project_.tracks, &Track::arm) == 1)
            target = &*std::ranges::find_if(project_.tracks, &Track::arm);
        if (!target || stopping || !boolProperty(payload,"recording") || !boolProperty(payload,"playing",playing_.load()))
            return error("recording_not_ready", "Select one recording track and start playback");
    }
    if (project_.transport.recording && !viewing && !(targeting && transientTransport))
        return error("recording_active", "Stop recording before changing the project");
    if (startingRecording) {
        recordingStartState_ = project_;
        recordedInTake_ = false;
        droppedMidiNotes_.store(0);
    }
    if (stopping) {
        // Close the MIDI producer before finalizing the take on the command thread.
        {
            std::scoped_lock lock(midiMutex_);
            recording_.store(false);
            finishActiveMidiNotesLocked(playheadBeats_.load());
            recordingTarget_.reset();
        }
        drainRecordedNotes();
        previewNote_.store(nullptr);
        effectsResetRequested_.store(true);
    }
    const auto before = project_;
    // Keep note-on/off and the playhead/target transition on the same side of the cut.
    std::unique_lock midiLock(midiMutex_, std::defer_lock);
    if (target || (project_.transport.recording && !stopping && transportCommand &&
        (!property(payload,"position").isVoid() || !rawBeat.isVoid()))) {
        midiLock.lock();
        finishActiveMidiNotesLocked(playheadBeats_.load());
        if (target) recordingTarget_ = AudioSnapshot::RecordTarget{
            target->id, voiceForInstrument(target->instrument,target->role),
            target->volume, target->pan, targeting ? boolProperty(payload,"monitor_input",true) : target->monitor};
    }
    const auto failure = mutate(type, payload);
    if (midiLock.owns_lock()) midiLock.unlock();
    if (failure.has_value()) {
        project_ = before;
        return error("command_rejected", *failure);
    }

    const auto transportPersistent = type == "transport.set_state" &&
        (!property(payload, "tempo").isVoid() || !property(payload, "bpm").isVoid() ||
         !property(payload, "loop").isVoid() || !property(payload, "loop_start_beats").isVoid() ||
         !property(payload, "loop_end_beats").isVoid() || !property(payload, "metronome").isVoid());
    const auto transient = type == "selection.set" ||
        (transportCommand && !justFinalizedRecording_ && !transportPersistent);
    if (justFinalizedRecording_ && recordingStartState_.has_value())
        undo_.push_back(*recordingStartState_);
    else if (!transient)
        undo_.push_back(before);
    if (!transient) { redo_.clear(); ++project_.revision; }
    if (!transient)
        rebuildAudioSnapshot();
    log_.push_back({
        stringProperty(command, "command_id", newId("cmd")),
        idempotencyKey,
        stringProperty(command, "source", "unknown"),
        type,
        stringProperty(command, "reason"),
        baseRevision,
        project_.revision,
    });
    if (justFinalizedRecording_)
        recordingStartState_.reset();
    return ok(object({
        {"schema", "reidom-command-result/v2"},
        {"accepted", true},
        {"command_id", log_.back().id},
        {"base_revision", baseRevision},
        {"result_revision", project_.revision},
        {"snapshot", snapshotBundle()},
    }));
}

std::optional<juce::String> ReidomEngine::mutate(const juce::String& type, const juce::var& payload) {
    if (type == "selection.set") {
        project_.selectedTrackIds = stringArrayProperty(payload, "track_ids");
        project_.selectedNoteIds = stringArrayProperty(payload, "note_ids");
        project_.selectedClipIds = stringArrayProperty(payload, "clip_ids");
        const auto range = property(payload, "range");
        if (!range.isVoid()) {
            project_.selectionStartBeat = std::max(0.0, doubleProperty(range, "start_beats"));
            project_.selectionEndBeat = std::max(
                project_.selectionStartBeat, doubleProperty(range, "end_beats", project_.selectionStartBeat));
        }
        else project_.selectionStartBeat = project_.selectionEndBeat = 0.0;
        return std::nullopt;
    }
    if (type == "song.set_structure") return setSongStructure(payload);
    if (type == "song.duplicate_section") return duplicateSongSection(payload);
    if (type == "master.set_state") return setMaster(payload);
    if (type == "transport.panic")
        return mutate("transport.set_state", object({{"playing", false}, {"recording", false}}));
    if (type == "transport.set_state") {
        if (!property(payload, "position_beats").isVoid()) {
            effectsResetRequested_.store(true);
            const auto beat = doubleProperty(payload,"position_beats");
            playheadBeats_.store(beat);
            project_.transport.position = positionFromBeats(beat);
        } else if (!property(payload, "position").isVoid()) {
            effectsResetRequested_.store(true);
            project_.transport.position = stringProperty(payload, "position");
            playheadBeats_.store(beatsFromPosition(project_.transport.position));
        }
        if (!property(payload, "tempo").isVoid() || !property(payload, "bpm").isVoid())
            project_.transport.tempo = std::clamp(
                doubleProperty(payload, "tempo", doubleProperty(payload, "bpm", project_.transport.tempo)),
                20.0, 300.0);
        assignBool(payload, "loop", project_.transport.loop);
        assignBool(payload, "punch", project_.transport.punch);
        assignBool(payload, "metronome", project_.transport.metronome);
        assignBool(payload, "sync", project_.transport.sync);
        assignBool(payload, "playing", project_.transport.playing);
        const auto wasRecording = project_.transport.recording;
        assignBool(payload, "recording", project_.transport.recording);
        if (!project_.transport.playing)
            project_.transport.recording = false;
        if (!property(payload, "loop_start_beats").isVoid())
            project_.transport.loopStartBeat = std::max(0.0,
                doubleProperty(payload, "loop_start_beats"));
        if (!property(payload, "loop_end_beats").isVoid())
            project_.transport.loopEndBeat = std::max(
                project_.transport.loopStartBeat + 0.25,
                doubleProperty(payload, "loop_end_beats"));
        if (wasRecording && !project_.transport.recording)
            justFinalizedRecording_ = recordedInTake_;
        recording_.store(project_.transport.recording);
        playing_.store(project_.transport.playing);
        return std::nullopt;
    }
    if (type == "routes.set_state")
        return mutateRoute(payload);
    if (type == "effects.set_state")
        return mutateEffects(payload);
    if (type == "arrangement.add_track")
        return addArrangementTrack(payload);
    if (type == "tracks.import_midi")
        return appendMidiTracks(payload);
    if (type.startsWith("tracks."))
        return mutateTracks(type, payload);
    if (type.startsWith("notes."))
        return mutateNotes(type, payload);
    if (type.startsWith("clips."))
        return mutateClips(type, payload);
    return "Unsupported command type: " + type;
}

std::optional<juce::String> ReidomEngine::addArrangementTrack(const juce::var& payload) {
    const auto* events = property(payload, "notes").getArray();
    if (events == nullptr || events->isEmpty())
        return "Arrangement track requires at least one note";
    if (events->size() > 4096)
        return "Arrangement track is limited to 4096 notes";

    Track track;
    track.id = newId("track");
    track.name = stringProperty(payload, "name", "AI Arrangement").substring(0, 80);
    track.role = stringProperty(payload, "role", "accompaniment").substring(0, 40);
    track.instrument = stringProperty(payload, "instrument", "piano").substring(0, 80);
    track.color = stringProperty(payload, "color", "#7c6ee6");

    Clip clip;
    clip.id = newId("clip");
    clip.trackId = track.id;
    clip.name = stringProperty(payload, "clip_name", track.name + " Part").substring(0, 80);
    clip.start = std::numeric_limits<double>::max();
    double end = 0.0;
    for (const auto& event : *events) {
        const auto bar = std::max(1, intProperty(event, "bar", 1));
        const auto beat = std::clamp(doubleProperty(event, "b", 1.0), 1.0, project_.numerator + 0.99999);
        const auto start = std::max(0.0, doubleProperty(
            event, "start_beats", ((bar - 1) * project_.numerator + beat - 1.0) * (4.0 / project_.denominator)));
        const auto duration = std::max(
            0.03125, doubleProperty(event, "duration_beats", doubleProperty(event, "l", 0.25)));
        Note note{
            newId("note"),
            std::clamp(intProperty(event, "pitch", intProperty(event, "n", 60)), 0, 127),
            start,
            duration,
            std::clamp(intProperty(event, "velocity", intProperty(event, "v", 90)), 1, 127),
        };
        clip.start = std::min(clip.start, start);
        end = std::max(end, start + duration);
        clip.notes.push_back(note);
    }
    if (clip.start == std::numeric_limits<double>::max())
        clip.start = 0.0;
    clip.duration = std::max(0.25, end - clip.start);
    project_.tracks.push_back(track);
    project_.clips.push_back(clip);
    project_.selectedNoteIds.clear();
    project_.selectedClipIds = {clip.id};
    return std::nullopt;
}


std::optional<juce::String> ReidomEngine::mutateTracks(const juce::String& type, const juce::var& payload) {
    if (type == "tracks.add") {
        const auto createClip = boolProperty(payload, "create_clip", true);
        const auto kind = stringProperty(payload,"kind","midi");
        if ((kind != "midi" && kind != "instrument") || stringProperty(payload,"type","midi") != "midi")
            return "Audio tracks are not supported in this version";
        if (project_.tracks.size() >= kMaxRealtimeTracks)
            return "A project supports up to 64 tracks";
        if (createClip && project_.clips.size() >= 2048)
            return "A project supports up to 2048 clips";
        Track track;
        track.id = newId("track");
        track.name = stringProperty(payload, "name", "新建轨道").substring(0, 80);
        track.role = stringProperty(payload, "role", "midi").substring(0, 40);
        track.instrument = stringProperty(payload, "instrument", "piano").substring(0, 80);
        if (track.instrument == "sampler")
            if (auto failure = setTrackSampler(track, property(payload, "sampler"))) return failure;
        if (track.instrument == "soundfont")
            if (auto failure = setTrackSoundFont(track, property(payload,"soundfont"))) return failure;
        track.color = stringProperty(payload, "color", colorForTrack(static_cast<int>(project_.tracks.size())));
        project_.tracks.push_back(track);
        if (createClip) {
            Clip clip;
            clip.id = newId("clip");
            clip.trackId = track.id;
            clip.name = track.name + " 片段";
            clip.start = std::max(0.0, doubleProperty(payload, "start_beats", playheadBeats_.load()));
            clip.duration = std::max(0.25, doubleProperty(payload, "duration_beats", 4.0));
            project_.clips.push_back(std::move(clip));
        }
        project_.selectedTrackIds = {track.id};
        project_.selectedClipIds.clear();
        project_.selectedNoteIds.clear();
        return std::nullopt;
    }
    const auto trackId = stringProperty(payload, "track_id");
    const auto found = std::ranges::find(project_.tracks, trackId, &Track::id);
    if (found == project_.tracks.end())
        return "Unknown track: " + trackId;
    if (type == "tracks.delete") {
        std::erase_if(project_.clips, [&](const Clip& clip) { return clip.trackId == trackId; });
        project_.tracks.erase(found);
        project_.selectedTrackIds.clear();
        project_.selectedClipIds.clear();
        project_.selectedNoteIds.clear();
        return std::nullopt;
    }
    if (type == "tracks.rename") {
        const auto name = stringProperty(payload, "name").trim().substring(0, 80);
        if (name.isEmpty())
            return "Track name is required";
        found->name = name;
        return std::nullopt;
    }
    if (type == "tracks.set_instrument") {
        const auto instrument = stringProperty(payload, "instrument", "piano").substring(0, 80);
        if (instrument == "sampler") {
            if (auto failure = setTrackSampler(*found, property(payload, "sampler"))) return failure;
        } else {
            found->sampler = {};
        }
        if (instrument!="drums" && instrument!="drum-kit") found->drumSamples = {};
        if (instrument=="soundfont") {
            if (auto failure=setTrackSoundFont(*found,property(payload,"soundfont"))) return failure;
        } else found->soundFont={};
        found->instrument = instrument;
        found->role = stringProperty(payload, "role", found->role).substring(0, 40);
        return std::nullopt;
    }
    if (type == "tracks.set_drum_sample") {
        if (found->instrument!="drums" && found->instrument!="drum-kit")
            return "Drum samples require a drum kit";
        const auto pitch = property(payload,"pitch");
        if (!pitch.isInt()) return "Invalid drum pad pitch";
        const auto index = reidom::audio::drumPadIndex(static_cast<int>(pitch));
        if (index<0) return "Unknown drum pad pitch";
        if (boolProperty(payload,"reset")) {
            found->drumSamples[static_cast<std::size_t>(index)] = {};
            return std::nullopt;
        }
        return setTrackSampler(*found,property(payload,"sampler"),index);
    }
    if (type == "tracks.reorder") {
        const auto oldIndex = static_cast<int>(std::distance(project_.tracks.begin(), found));
        const auto newIndex = std::clamp(intProperty(payload, "index", oldIndex), 0,
                                         static_cast<int>(project_.tracks.size()) - 1);
        auto track = *found;
        project_.tracks.erase(found);
        project_.tracks.insert(project_.tracks.begin() + newIndex, std::move(track));
        return std::nullopt;
    }
    return "Unsupported track command: " + type;
}

std::optional<juce::String> ReidomEngine::setTrackSampler(Track& track, const juce::var& payload, int pad) {
    auto& current = pad<0 ? track.sampler : track.drumSamples[static_cast<std::size_t>(pad)];
    auto sound = current;
    if (auto failure = reidom::audio::readSamplerSound(payload, sound)) return failure;
    if (pad>=0 && sound.rootPitch!=reidom::audio::kDrumPadPitches[static_cast<std::size_t>(pad)])
        return "The original pitch must match the drum pad";
    auto totalBytes = sound.source->fileBytes;
    const auto addBytes = [&](const reidom::audio::SamplerSound& sample) {
        if (&sample!=&current && sample.source) totalBytes += sample.source->fileBytes;
    };
    for (const auto& item : project_.tracks) {
        if (item.id!=track.id || pad>=0) addBytes(item.sampler);
        for (const auto& itemPad : item.drumSamples) addBytes(itemPad);
    }
    if (totalBytes > reidom::audio::kMaxProjectSampleBytes)
        return "Embedded audio samples are limited to 2 MiB per project";
    if (sound.source != current.source) {
        std::unordered_set<const reidom::audio::SampleData*> sources;
        std::size_t memory = 0;
        const auto account = [&](const reidom::audio::SamplerSound& sampler) {
            const auto* sample = sampler.source.get();
            if (sample && sources.insert(sample).second)
                memory += sample->frames.size() * sizeof(float) + sample->encodedWav.length();
        };
        const auto accountState = [&](const ProjectState& state) {
            for (const auto& item : state.tracks) {
                account(item.sampler);
                for (const auto& itemPad : item.drumSamples) account(itemPad);
            }
        };
        account(sound);
        accountState(project_);
        for (const auto& state : undo_) accountState(state);
        for (const auto& state : redo_) accountState(state);
        if (memory > 32 * 1024 * 1024)
            return "Sample history is full; save and reopen the project before replacing more samples";
    }
    current = std::move(sound);
    return std::nullopt;
}

std::optional<juce::String> ReidomEngine::setTrackSoundFont(Track& track, const juce::var& payload) {
    auto sound=track.soundFont;
    if (auto failure=reidom::audio::readSoundFont(payload,sound)) return failure;
    auto bytes=reidom::audio::soundFontBytes(sound);
    for (const auto& item : project_.tracks)
        if (item.id!=track.id) bytes+=reidom::audio::soundFontBytes(item.soundFont);
    if (bytes>reidom::audio::kSoundFontBytes) return "Project SoundFont budget is 6 MiB";
    std::unordered_set<const reidom::audio::SoundFontBank*> banks;
    std::size_t memory=0;
    const auto account=[&](const reidom::audio::SoundFont& font) {
        if (font.bank && banks.insert(font.bank.get()).second) memory+=reidom::audio::soundFontMemory(font);
    };
    const auto visit=[&](const ProjectState& state) { for (const auto& item : state.tracks) account(item.soundFont); };
    account(sound); visit(project_);
    for (const auto& state : undo_) visit(state);
    for (const auto& state : redo_) visit(state);
    if (memory>48*1024*1024) return "SoundFont history is full; save and reopen the project before changing banks";
    track.soundFont=std::move(sound);
    return std::nullopt;
}

std::optional<juce::String> ReidomEngine::mutateNotes(const juce::String& type, const juce::var& payload) {
    auto ids = stringArrayProperty(payload, "note_ids");
    if (type=="notes.transform") {
        auto* clip=findClip(stringProperty(payload,"clip_id"));
        if(!clip) return "Unknown transform clip";
        return transformNotes(*clip,property(payload,"ids"),property(payload,"fields"));
    }
    if (type == "notes.paste") {
        auto* clip = findClip(stringProperty(payload, "clip_id"));
        const auto values = property(payload, "notes");
        const auto* entries = values.getArray();
        if (!clip || !entries || entries->isEmpty() || entries->size() > 4096)
            return "Paste requires an existing clip and 1–4096 notes";
        std::size_t existing = 0;
        for (const auto& part : project_.clips) existing += part.notes.size();
        if (existing + static_cast<std::size_t>(entries->size()) > kProjectNoteLimit)
            return "A project supports up to 65536 notes";
        std::vector<Note> notes;
        notes.reserve(static_cast<std::size_t>(entries->size()));
        for (const auto& entry : *entries) {
            const auto start = doubleProperty(entry, "start_beats", -1);
            const auto duration = doubleProperty(entry, "duration_beats", -1);
            const auto pitch = doubleProperty(entry, "pitch", -1);
            const auto velocity = doubleProperty(entry, "velocity", -1);
            const auto channel = doubleProperty(entry, "channel", -1);
            if (!std::isfinite(start) || !std::isfinite(duration) ||
                start < clip->start || duration < kMinimumNoteBeats ||
                start + duration > clip->start + clip->duration + 1e-8 ||
                !std::isfinite(pitch) || pitch < 0 || pitch > 127 || pitch != std::floor(pitch) ||
                !std::isfinite(velocity) || velocity < 1 || velocity > 127 || velocity != std::floor(velocity) ||
                !std::isfinite(channel) || channel < 1 || channel > 16 || channel != std::floor(channel))
                return "Pasted notes must fit the target clip and use valid MIDI values";
            notes.push_back({newId("note"), static_cast<int>(pitch), start, duration,
                             static_cast<int>(velocity), static_cast<int>(channel)});
            if (auto failure = audio::readPerformance(property(entry,"performance"),notes.back().performance)) return failure;
        }
        project_.selectedTrackIds = {clip->trackId};
        project_.selectedClipIds.clear();
        project_.selectedNoteIds.clear();
        for (const auto& note : notes) project_.selectedNoteIds.push_back(note.id);
        clip->notes.insert(clip->notes.end(), notes.begin(), notes.end());
        return std::nullopt;
    }
    if (type == "notes.add") {
        auto* clip = findClip(stringProperty(payload, "clip_id"));
        if (clip == nullptr)
            return "Unknown clip";
        const auto start = doubleProperty(payload, "start_beats", clip->start);
        const auto duration = doubleProperty(payload, "duration_beats", 1.0);
        if (!std::isfinite(start) || !std::isfinite(duration) || start < clip->start ||
            duration < kMinimumNoteBeats || start + duration > clip->start + clip->duration + 1e-8)
            return "New note must fit in the selected clip";
        std::size_t noteCount = 0;
        for (const auto& part : project_.clips) noteCount += part.notes.size();
        if (noteCount >= kProjectNoteLimit)
            return "A project supports up to 65536 notes";
        Note note{
            newId("note"),
            std::clamp(intProperty(payload, "pitch", 60), 0, 127),
            start,
            duration,
            std::clamp(intProperty(payload, "velocity", 90), 1, 127),
        };
        if (auto failure = audio::readPerformance(property(payload,"performance"),note.performance)) return failure;
        clip->notes.push_back(note);
        clip->notes.back().channel=std::clamp(intProperty(payload,"channel",1),1,16);
        project_.selectedNoteIds = {note.id};
        project_.selectedClipIds.clear();
        return std::nullopt;
    }
    if (type == "notes.batch_update") {
        if (!property(payload, "clip_id").isVoid())
            return applyClipNoteTiming(payload);
        const auto* edits = property(payload, "edits").getArray();
        if (edits == nullptr || edits->isEmpty())
            return "Batch update requires edits";
        if (edits->size() > 4096)
            return "Batch update is limited to 4096 notes";
        std::set<juce::String> matched;
        for (auto& clip : project_.clips) {
            for (auto& note : clip.notes) {
                for (const auto& edit : *edits) {
                    const auto noteId = stringProperty(
                        edit, "note_id", stringProperty(edit, "noteId"));
                    if (note.id != noteId)
                        continue;
                    note.start = std::max(0.0, note.start + doubleProperty(
                        edit, "delta_beats", doubleProperty(edit, "deltaBeats")));
                    if (!property(edit, "velocity").isVoid())
                        note.velocity = std::clamp(
                            intProperty(edit, "velocity", note.velocity), 1, 127);
                    matched.insert(note.id);
                }
            }
        }
        if (matched.empty())
            return "Batch update did not match any notes";
        project_.selectedNoteIds.assign(matched.begin(), matched.end());
        project_.selectedClipIds.clear();
        return std::nullopt;
    }
    if (ids.empty())
        ids = project_.selectedNoteIds;
    if (ids.empty())
        return "Command requires note_ids or an active note selection";
    const std::set<juce::String> selected(ids.begin(), ids.end());

    if (type == "notes.delete") {
        std::size_t found = 0;
        for (const auto& clip : project_.clips)
            found += std::count_if(clip.notes.begin(), clip.notes.end(), [&](const Note& note) { return selected.contains(note.id); });
        if (found != selected.size())
            return "One or more notes no longer exist";
        for (auto& clip : project_.clips)
            std::erase_if(clip.notes, [&](const Note& note) { return selected.contains(note.id); });
        project_.selectedNoteIds.clear();
        return std::nullopt;
    }
    if (type == "notes.duplicate") {
        const auto offset = doubleProperty(payload, "delta_beats", 1.0);
        if (!std::isfinite(offset))
            return "Duplicate offset must be finite";
        std::size_t count = 0, found = 0;
        for (const auto& clip : project_.clips) {
            count += clip.notes.size();
            for (const auto& note : clip.notes) {
                if (!selected.contains(note.id)) continue;
                ++found;
                const auto start = note.start + offset;
                if (start < clip.start || start + note.duration > clip.start + clip.duration + 1e-8)
                    return "Duplicated notes must fit in their clips";
            }
        }
        if (found != selected.size() || count + found > kProjectNoteLimit)
            return "Duplicate requires existing notes within the project note limit";
        std::vector<juce::String> created;
        for (auto& clip : project_.clips) {
            const auto originalCount = clip.notes.size();
            for (std::size_t index = 0; index < originalCount; ++index) {
                const auto& note = clip.notes[index];
                if (!selected.contains(note.id))
                    continue;
                auto copy = note;
                copy.id = newId("note");
                if (copy.splitId.isNotEmpty()) copy.splitId = copy.id;
                copy.start += offset;
                clip.notes.push_back(copy);
                created.push_back(copy.id);
            }
        }
        project_.selectedNoteIds = created;
        return std::nullopt;
    }

    const bool move = type == "notes.move";
    const bool resize = type == "notes.resize";
    const bool transpose = type == "notes.transpose";
    const bool quantize = type == "notes.quantize";
    double beats = 0;
    int semitones = 0;
    if (move || resize || transpose) {
        NoteEditBounds bounds;
        std::size_t found = 0;
        for (const auto& clip : project_.clips)
            for (const auto& note : clip.notes)
                if (selected.contains(note.id)) {
                    bounds.include(clip, note);
                    ++found;
                }
        if (found != selected.size())
            return "One or more notes no longer exist";
        const auto requested = doubleProperty(payload, "delta_beats");
        if (!std::isfinite(requested))
            return "Note movement must be finite";
        if (move) beats = std::clamp(requested, bounds.firstMove, bounds.lastMove);
        if (resize) beats = std::clamp(requested, bounds.shortestResize, bounds.longestResize);
        semitones = std::clamp(intProperty(payload, transpose ? "semitones" : "delta_pitch"), bounds.down, bounds.up);
    }
    const auto grid = doubleProperty(payload, "grid_beats", 0.25);
    if (quantize && (!std::isfinite(grid) || grid < kMinimumNoteBeats || grid > 100000.0))
        return "Quantize grid is out of range";

    bool matched = false;
    for (auto& clip : project_.clips) {
        for (auto& note : clip.notes) {
            if (!selected.contains(note.id))
                continue;
            matched = true;
            if (transpose)
                note.pitch += semitones;
            else if (move) {
                note.start += beats;
                note.pitch += semitones;
            } else if (resize)
                note.duration += beats;
            else if (type == "notes.velocity")
                note.velocity = std::clamp(intProperty(payload, "velocity", note.velocity), 1, 127);
            else if (quantize) {
                NoteEditBounds bounds;
                bounds.include(clip, note);
                const auto first = std::ceil((note.start + bounds.firstMove - 1e-8) / grid);
                const auto last = std::floor((note.start + bounds.lastMove + 1e-8) / grid);
                if (first <= last)
                    note.start = std::clamp(std::round(note.start / grid), first, last) * grid;
            } else
                return "Unsupported note command: " + type;
        }
    }
    return matched ? std::nullopt : std::optional<juce::String>("No matching notes");
}

std::optional<juce::String> ReidomEngine::mutateClips(const juce::String& type, const juce::var& payload) {
    if (type == "clips.paste")
        return pasteClips(payload);
    if (type == "clips.insert_time")
        return insertTrackTime(payload);
    if (type == "clips.create") {
        const auto trackId = stringProperty(payload, "track_id");
        if (findTrack(trackId) == nullptr)
            return "Unknown track: " + trackId;
        Clip clip;
        clip.id = newId("clip");
        clip.trackId = trackId;
        clip.name = stringProperty(payload, "name", "MIDI 片段").substring(0, 80);
        clip.start = std::max(0.0, doubleProperty(payload, "start_beats"));
        clip.duration = std::max(0.25, doubleProperty(payload, "duration_beats", 4.0));
        project_.clips.push_back(clip);
        project_.selectedClipIds = {clip.id};
        project_.selectedNoteIds.clear();
        return std::nullopt;
    }
    if (type == "clips.rename") {
        const auto ids = stringArrayProperty(payload, "clip_ids");
        if (ids.size() != 1)
            return "Clip rename requires exactly one clip";
        auto* clip = findClip(ids.front());
        if (clip == nullptr)
            return "Unknown clip: " + ids.front();
        const auto name = stringProperty(payload, "name").trim().substring(0, 80);
        if (name.isEmpty())
            return "Clip name is required";
        clip->name = name;
        project_.selectedClipIds = {clip->id};
        project_.selectedNoteIds.clear();
        return std::nullopt;
    }
    if (type == "clips.set_properties") {
        const auto ids = stringArrayProperty(payload, "clip_ids");
        if (ids.size() != 1)
            return "Clip properties require exactly one clip";
        auto* clip = findClip(ids.front());
        if (clip == nullptr)
            return "Unknown clip: " + ids.front();
        const auto name = stringProperty(payload, "name", clip->name).trim().substring(0, 80);
        if (name.isEmpty())
            return "Clip name is required";
        const auto oldStart = clip->start;
        const auto newStart = std::max(0.0, doubleProperty(payload, "start_beats", oldStart));
        clip->name = name;
        clip->start = newStart;
        clip->duration = std::max(0.25, doubleProperty(payload, "duration_beats", clip->duration));
        for (auto& note : clip->notes)
            note.start = std::max(newStart, note.start + newStart - oldStart);
        project_.selectedClipIds = {clip->id};
        project_.selectedNoteIds.clear();
        return std::nullopt;
    }
    auto ids = stringArrayProperty(payload, "clip_ids");
    if (ids.empty())
        ids = project_.selectedClipIds;
    if (ids.empty())
        return "Command requires clip_ids or an active clip selection";
    if (type == "clips.move")
        return moveClips(payload, ids);
    const std::set<juce::String> selected(ids.begin(), ids.end());
    const auto delta = doubleProperty(payload, "delta_beats");
    const auto isSelected = [&](const Clip& clip) { return selected.contains(clip.id); };
    if (type == "clips.delete" &&
        static_cast<std::size_t>(std::count_if(project_.clips.begin(), project_.clips.end(), isSelected)) != selected.size())
        return "One or more clips no longer exist";
    if (type == "clips.duplicate") {
        SplitCopies copies;
        const auto original = project_.clips;
        std::vector<juce::String> created;
        for (const auto& clip : original) {
            if (!selected.contains(clip.id))
                continue;
            auto copy = clip;
            copy.id = newId("clip");
            copy.name += " Copy";
            copy.start = std::max(0.0, copy.start + (delta == 0.0 ? 4.0 : delta));
            for (auto& note : copy.notes) {
                note.id = newId("note");
                copies.remap(note);
                note.start = std::max(0.0, note.start + (delta == 0.0 ? 4.0 : delta));
            }
            project_.clips.push_back(copy);
            created.push_back(copy.id);
        }
        project_.selectedClipIds = created;
        project_.selectedNoteIds.clear();
        return std::nullopt;
    }
    if (type == "clips.delete") {
        const auto before = project_.clips.size();
        std::erase_if(project_.clips, [&](const Clip& clip) { return selected.contains(clip.id); });
        project_.selectedClipIds.clear();
        project_.selectedNoteIds.clear();
        return project_.clips.size() < before
            ? std::nullopt
            : std::optional<juce::String>("No matching clips");
    }
    if (type == "clips.split") {
        const auto splitBeat = doubleProperty(payload, "at_beats", playheadBeats_.load());
        if (!std::isfinite(splitBeat)) return "Invalid split position";
        std::size_t noteCount = 0, matched = 0;
        std::vector<Clip> created;
        for (auto& clip : project_.clips) {
            noteCount += clip.notes.size();
            if (!selected.contains(clip.id)) continue;
            ++matched;
            const auto oldEnd = clip.start + clip.duration;
            if (splitBeat <= clip.start + kSplitTolerance || splitBeat >= oldEnd - kSplitTolerance) continue;
            if (splitBeat - clip.start < kMinimumNoteBeats || oldEnd - splitBeat < kMinimumNoteBeats)
                return "Split too close to clip edge (minimum 1/32 beat)";
            Clip right{newId("clip"), clip.trackId, clip.name, splitBeat, oldEnd - splitBeat, {}};
            std::vector<Note> leftNotes;
            for (const auto& note : clip.notes) {
                const auto noteEnd = note.start + note.duration;
                if (noteEnd <= splitBeat + kSplitTolerance) leftNotes.push_back(note);
                else if (note.start >= splitBeat - kSplitTolerance) {
                    right.notes.push_back(note);
                    if (note.start < splitBeat) right.notes.back().start = splitBeat;
                } else {
                    auto left = note;
                    if (left.splitId.isEmpty()) left.splitId = newId("tie");
                    left.duration = splitBeat - note.start;
                    leftNotes.push_back(left);
                    auto rightNote = left;
                    rightNote.id = newId("note");
                    rightNote.start = splitBeat;
                    rightNote.duration = noteEnd - splitBeat;
                    right.notes.push_back(rightNote);
                    ++noteCount;
                }
            }
            clip.notes = std::move(leftNotes);
            clip.duration = splitBeat - clip.start;
            created.push_back(std::move(right));
        }
        if (matched != selected.size()) return "One or more clips no longer exist";
        if (project_.clips.size()+created.size()>2048 || noteCount>kProjectNoteLimit)
            return "Split exceeds project clip or note limit";
        if (created.empty())
            return "Split point must be inside a selected clip";
        project_.selectedNoteIds.clear();
        project_.selectedClipIds.clear();
        for (auto& clip : created) {
            project_.selectedClipIds.push_back(clip.id);
            project_.clips.push_back(std::move(clip));
        }
        return std::nullopt;
    }
    bool matched = false;
    for (auto& clip : project_.clips) {
        if (!selected.contains(clip.id))
            continue;
        matched = true;
        if (type == "clips.resize")
            clip.duration = std::max(0.03125, clip.duration + delta);
        else if (type == "clips.trim_start") {
            const auto oldEnd = clip.start + clip.duration;
            clip.start = std::clamp(clip.start + delta, 0.0, std::max(0.0, oldEnd - 0.03125));
            clip.duration = oldEnd - clip.start;
        }
        else
            return "Unsupported clip command: " + type;
    }
    return matched ? std::nullopt : std::optional<juce::String>("No matching clips");
}

}  // namespace reidom::engine
