#include "ReidomEngine.h"

#include "MixSettings.h"
#include <algorithm>
#include "SongStructure.h"
#include "SplitNotes.h"
#include "ProjectTiming.h"
#include <cmath>
#include <limits>
#include <set>
#include <utility>

#include "../audio/DeviceSettings.h"
#include "../protocol/JsonUtils.h"

namespace reidom::engine {


juce::var ReidomEngine::exportProject() const {
    return ok(object({
        {"schema", "reidom-project-file/v1"},
        {"file_name", project_.name + ".reidom"},
        {"project", projectVar(selectionVar(), true)},
    }));
}

juce::var ReidomEngine::importProject(const juce::var& request) {
    ProjectState loaded;
    const auto decoded = decodeProject(property(request, "project"), loaded);
    if (!boolProperty(decoded, "ok")) return decoded;
    activateProject(std::move(loaded));
    return ok(snapshotBundle());
}

juce::var ReidomEngine::decodeProject(const juce::var& value, ProjectState& loaded) {
    if (stringProperty(value, "schema") != "reidom-project/v1")
        return error("invalid_project", "Expected reidom-project/v1");
    const auto formatVersion = intProperty(value, "format_version", 1);
    if (formatVersion < 1 || formatVersion > 3) return error("unsupported_project_version", "Unsupported project format version");
    std::size_t importedNoteCount=0;
    std::set<juce::String> trackIds, clipIds, noteIds;
    const auto identity = [](const juce::var& item, const char* field, const char* prefix) {
        const auto id = property(item, field);
        if (id.isVoid()) return newId(prefix);
        return id.isString() && id.toString().length() <= 128 ? id.toString() : juce::String{};
    };
    if (const auto master = property(value,"master"); !master.isVoid()) {
        if (!master.isObject()) return error("invalid_master","Expected master settings object");
        const auto volume = property(master,"volume"), mute = property(master,"mute");
        if ((!volume.isVoid() && ((!volume.isInt()&&!volume.isInt64()&&!volume.isDouble()) || !std::isfinite(doubleProperty(master,"volume",-1)) || doubleProperty(master,"volume",-1)<0 || doubleProperty(master,"volume",-1)>1.5)) || (!mute.isVoid() && !mute.isBool())) return error("invalid_master","Invalid master volume or mute");
        if(!readBusSettings(master,loaded.master.bus)) return error("invalid_master","Invalid group effects, room settings, bus gains or limiter");
        loaded.master.volume=doubleProperty(master,"volume",1); loaded.master.mute=boolProperty(master,"mute");
    }
    // Older snapshots emitted synthetic sections; do not migrate those as music.
    if (formatVersion >= 2) {
        loaded.sections = property(value,"sections").clone(); loaded.markers = property(value,"markers").clone();
        if (auto failure = validateSections(loaded.sections)) return error("invalid_sections",*failure);
        if (auto failure = validateMarkers(loaded.markers)) return error("invalid_markers",*failure);
        if (const auto chords = property(value,"chords"); !chords.isVoid()) {
            if (auto failure = validateChords(chords)) return error("invalid_chords",*failure);
            loaded.chords = chords.clone();
        }
    }
    loaded.id = identity(value,"project_id","project");
    if (loaded.id.trim().isEmpty() || loaded.id == "empty")
        return error("invalid_project_id","The project ID is missing or reserved");
    loaded.name = stringProperty(value, "name", "Untitled Song").substring(0, 120);
    const auto revision = doubleProperty(value,"revision",1);
    if (!std::isfinite(revision) || revision < 0 || revision > 9007199254740990.0 || std::floor(revision) != revision)
        return error("invalid_project_revision","Invalid project revision");
    loaded.revision = static_cast<int64_t>(revision);
    loaded.keySignature = stringProperty(value, "key_signature", "unknown");
    const auto transport = property(value, "transport");
    const auto tempoMap = property(value,"tempo_map"), meterMap = property(value,"time_signatures");
    if (tempoMap.isVoid())
        loaded.transport.tempo = std::clamp(doubleProperty(transport,"tempo",120),20.0,300.0);
    if (auto failure = readProjectTiming(tempoMap,meterMap,loaded)) return error("invalid_timeline_map",*failure);
    loaded.transport.loop = boolProperty(transport, "loop");
    loaded.transport.metronome = boolProperty(transport, "metronome", true);
    loaded.transport.loopStartBeat = std::max(0.0,
        doubleProperty(transport, "loop_start_beats"));
    loaded.transport.loopEndBeat = std::max(
        loaded.transport.loopStartBeat,
        doubleProperty(transport, "loop_end_beats"));
    const auto trackList = property(value,"tracks"), clipList = property(value,"clips");
    if ((!trackList.isVoid() && !trackList.isArray()) || (!clipList.isVoid() && !clipList.isArray()))
        return error("invalid_project","Tracks and clips must be lists");
    std::size_t sampleBytes = 0, soundFontBytes = 0, vst3Slots=0;
    if (const auto* tracks = trackList.getArray()) {
        if(tracks->size()>static_cast<int>(kMaxRealtimeTracks))return error("track_budget_exceeded","A project supports up to 64 tracks");
        for (const auto& item : *tracks) {
            if (!item.isObject()) return error("invalid_track","Invalid track object");
            const auto kind = stringProperty(item,"kind","midi");
            if ((kind != "midi" && kind != "instrument") || stringProperty(item,"type","midi") != "midi")
                return error("unsupported_track_kind","Only MIDI tracks are playable in this version");
            Track track;
            track.id = identity(item,"track_id","track");
            if (track.id.trim().isEmpty() || !trackIds.insert(track.id).second)
                return error("invalid_track_id","Track IDs must be valid and unique");
            track.name = stringProperty(item, "name", "MIDI Track").substring(0, 80);
            track.role = stringProperty(item, "role", "midi").substring(0, 40);
            track.instrument = stringProperty(item, "instrument_ref", "piano").substring(0, 80);
            if (auto failure=reidom::audio::readVst3Slot(property(item,"vst3"),track.vst3))
                return error("invalid_vst3",*failure);
            if (auto failure=reidom::audio::readVst3Slot(property(item,"vst3_instrument"),track.vst3Instrument))
                return error("invalid_vst3",*failure);
            if (track.vst3.id.isNotEmpty() && track.vst3.id==track.vst3Instrument.id)
                return error("invalid_vst3","Instrument and effect must have separate slot IDs");
            vst3Slots += track.vst3.id.isNotEmpty() + track.vst3Instrument.id.isNotEmpty();
            if (vst3Slots>8) return error("vst3_budget","A project supports up to eight VST3 plug-ins");
            if (track.instrument == "sampler") {
                if (auto failure = reidom::audio::readSamplerSound(property(item, "sampler"), track.sampler))
                    return error("invalid_sampler", *failure);
                sampleBytes += track.sampler.source->fileBytes;
            }
            if (const auto pads = property(item,"drum_samples"); !pads.isVoid()) {
                if (track.instrument!="drums" && track.instrument!="drum-kit")
                    return error("invalid_drum_samples","Drum samples require a drum kit");
                if (auto failure = reidom::audio::readDrumSamples(pads,track.drumSamples))
                    return error("invalid_drum_samples",*failure);
                for (const auto& pad : track.drumSamples)
                    if (pad.source) sampleBytes += pad.source->fileBytes;
            }
            if (sampleBytes > reidom::audio::kMaxProjectSampleBytes)
                return error("sample_budget_exceeded", "Embedded audio samples are limited to 2 MiB per project");
            if (track.instrument=="soundfont") {
                if (auto failure=reidom::audio::readSoundFont(property(item,"soundfont"),track.soundFont,true))
                    return error("invalid_soundfont",*failure);
                soundFontBytes+=reidom::audio::soundFontBytes(track.soundFont);
                if (soundFontBytes>reidom::audio::kSoundFontBytes)
                    return error("soundfont_budget_exceeded","Project SoundFont budget is 6 MiB");
            }
            track.color = stringProperty(item, "color", "#6c7a91");
            track.mute = boolProperty(item, "mute");
            track.solo = boolProperty(item, "solo");
            track.arm = boolProperty(item, "arm");
            track.monitor = boolProperty(item, "monitor");
            track.volume = std::clamp(doubleProperty(item, "volume", 0.85), 0.0, 1.5);
            track.pan = std::clamp(doubleProperty(item, "pan", 0.0), -1.0, 1.0);
            if(!readVoices(item,track.voices)) return error("invalid_voices","Invalid monophonic mode or voice curves");
            if(!readRouting(item,track)) return error("invalid_routing","Invalid bus, room send or articulation map");
            readEffectSettings(track.effects, property(item, "effects"));
            if (const auto fades = property(item, "gain_fades"); !fades.isVoid())
                if (auto failure = reidom::audio::readGainFades(fades, track.gainFades))
                    return error("invalid_gain_fades", *failure);
            if (const auto points = property(item, "gain_points"); !points.isVoid())
                if (auto failure = reidom::audio::readGainPoints(points, track.gainPoints))
                    return error("invalid_gain_points", *failure);
            if (const auto events = property(item,"midi_events"); events.isArray()) {
                if (events.getArray()->size() > 65536) return error("midi_event_budget","Too many MIDI events");
                for (const auto& event : *events.getArray()) {
                    juce::MemoryBlock bytes; juce::MemoryOutputStream decoded(bytes,false);
                    const auto beat = doubleProperty(event,"start_beats",-1);
                    const auto valid = juce::Base64::convertFromBase64(decoded,stringProperty(event,"data_base64"));
                    decoded.flush();
                    if (!std::isfinite(beat) || beat < 0 || beat > 100000 || !valid || bytes.getSize() < 1 || bytes.getSize() > 3) return error("invalid_midi_event","Invalid preserved MIDI event");
                    const auto* raw = static_cast<const unsigned char*>(bytes.getData());
                    const auto kind = raw[0] & 0xf0;
                    const auto expected = kind == 0xc0 || kind == 0xd0 ? 2u : 3u;
                    if ((kind != 0xa0 && kind != 0xb0 && kind != 0xc0 && kind != 0xd0 && kind != 0xe0) || bytes.getSize() != expected ||
                        std::any_of(raw+1,raw+bytes.getSize(),[](auto byte){return byte >= 128;}))
                        return error("invalid_midi_event","Invalid channel controller or program event");
                }
                track.midiEvents = events.clone();
            }
            loaded.tracks.push_back(std::move(track));
        }
    }
    if (const auto* clips = clipList.getArray()) {
        if(clips->size()>2048)return error("clip_budget_exceeded","A project supports up to 2048 clips");
        for (const auto& item : *clips) {
            if (!item.isObject()) return error("invalid_clip","Invalid clip object");
            Clip clip;
            clip.id = identity(item,"clip_id","clip");
            if (clip.id.trim().isEmpty() || !clipIds.insert(clip.id).second)
                return error("invalid_clip_id","Clip IDs must be valid and unique");
            clip.trackId = stringProperty(item, "track_id");
            if (!trackIds.contains(clip.trackId))
                return error("invalid_clip_track","Clip refers to a missing track");
            clip.name = stringProperty(item, "name", "MIDI Clip").substring(0, 80);
            clip.start = std::max(0.0, doubleProperty(item, "start_beats"));
            clip.duration = std::max(0.03125, doubleProperty(item, "duration_beats", 4.0));
            const auto noteList = property(item,"notes");
            if (!noteList.isVoid() && !noteList.isArray())
                return error("invalid_notes","Notes must be a list");
            if (const auto* notes = noteList.getArray()) {
                importedNoteCount+=static_cast<std::size_t>(notes->size());
                if(importedNoteCount>65536)return error("note_budget_exceeded","A project supports up to 65536 notes");
                for (const auto& note : *notes) {
                    if (!note.isObject()) return error("invalid_note","Invalid note object");
                    const auto id = identity(note,"note_id","note");
                    if (id.trim().isEmpty() || !noteIds.insert(id).second)
                        return error("invalid_note_id","Note IDs must be valid and unique");
                    const auto splitId = stringProperty(note,"split_id");
                    if (splitId.length()>80) return error("invalid_note","Invalid split id");
                    clip.notes.push_back({
                        id,
                        std::clamp(intProperty(note, "pitch", 60), 0, 127),
                        std::max(0.0, doubleProperty(note, "start_beats")),
                        std::max(splitId.isEmpty()?kMinimumNoteBeats:kSplitTolerance, doubleProperty(note, "duration_beats", 1.0)),
                        std::clamp(intProperty(note, "velocity", 90), 1, 127),
                        std::clamp(intProperty(note,"channel",1),1,16),
                    });
                    clip.notes.back().splitId = splitId;
                    if (auto failure = audio::readPerformance(property(note,"performance"),clip.notes.back().performance))
                        return error("invalid_performance",*failure);
                }
            }
            loaded.clips.push_back(std::move(clip));
        }
    }
    const auto selection = property(value, "selection");
    loaded.selectedTrackIds = stringArrayProperty(selection, "selected_track_ids");
    loaded.selectedNoteIds = stringArrayProperty(selection, "selected_note_ids");
    loaded.selectedClipIds = stringArrayProperty(selection, "selected_clip_ids");
    const auto keepExisting = [](auto& ids, const auto& known) {
        std::set<juce::String> seen;
        std::erase_if(ids, [&](const auto& id){return !known.contains(id) || !seen.insert(id).second;});
    };
    keepExisting(loaded.selectedTrackIds,trackIds);
    keepExisting(loaded.selectedClipIds,clipIds);
    keepExisting(loaded.selectedNoteIds,noteIds);
    const auto range = property(selection, "range");
    loaded.selectionStartBeat = std::max(0.0, doubleProperty(range, "start_beats"));
    loaded.selectionEndBeat = std::max(
        loaded.selectionStartBeat, doubleProperty(range, "end_beats", loaded.selectionStartBeat));
    return ok({});
}

void ReidomEngine::activateProject(ProjectState&& loaded) {
    ++editEpoch_;
    project_ = std::move(loaded);
    clearProjectHistory();
    resetTransport();
    rebuildAudioSnapshot();
}


juce::var ReidomEngine::projectVar(const juce::var& selection, bool includeSampleData) const {
    return serializeProject(project_, selection, editState(), transportVar(), includeSampleData);
}

juce::var ReidomEngine::serializeProject(const ProjectState& project, juce::var selection,
    juce::var editing, juce::var transport, bool includeSampleData) const {
    std::vector<juce::var> tracks;
    for (const auto& track : project.tracks) {
        std::vector<juce::var> clipIds;
        for (const auto& clip : project.clips)
            if (clip.trackId == track.id)
                clipIds.push_back(clip.id);
        auto item = object({
            {"track_id", track.id}, {"name", track.name}, {"type", "midi"},
            {"role", track.role}, {"color", track.color}, {"mute", track.mute},
            {"solo", track.solo}, {"arm", track.arm}, {"monitor", track.monitor},
            {"monophonic",track.voices.monophonic},{"voice_curves",voiceCurves(track)},
            {"bus",track.routing.group},{"room_send",track.routing.send},{"articulation_map",switchMap(track)},
        {"volume", track.volume}, {"pan", track.pan},
            {"gain_fades", reidom::audio::gainFadesVar(track.gainFades)},
            {"gain_points", reidom::audio::gainPointsVar(track.gainPoints)},
            {"effects", effectSettingsVar(track.effects)}, {"midi_events",track.midiEvents.clone()},
            {"instrument_ref", track.instrument}, {"clip_ids", array(clipIds)},
        });
        if (!includeSampleData) {
            const auto sound = track.soundFont.bank ? track.soundFont : reidom::audio::starterInstrument(track.instrument);
            if (sound.bank && (track.vst3Instrument.id.isEmpty() || track.vst3Instrument.bypass))
                item.getDynamicObject()->setProperty("playable_keys", reidom::audio::soundFontKeyMap(sound));
        }
        if (track.sampler.source)
            item.getDynamicObject()->setProperty("sampler", reidom::audio::samplerSoundVar(track.sampler, includeSampleData));
        if (track.soundFont.bank)
            item.getDynamicObject()->setProperty("soundfont",reidom::audio::soundFontVar(track.soundFont,includeSampleData));
        if (track.vst3.id.isNotEmpty())
            item.getDynamicObject()->setProperty("vst3",vst3Status(track,includeSampleData));
        if (track.vst3Instrument.id.isNotEmpty())
            item.getDynamicObject()->setProperty("vst3_instrument",vst3Status(track,includeSampleData,true));
        if (std::ranges::any_of(track.drumSamples,[](const auto& pad){ return pad.source!=nullptr; }))
            item.getDynamicObject()->setProperty("drum_samples",reidom::audio::drumSamplesVar(track.drumSamples,includeSampleData));
        tracks.push_back(std::move(item));
    }
    std::vector<juce::var> clips;
    for (const auto& clip : project.clips)
        clips.push_back(clipVar(clip));
    return object({
        {"schema", "reidom-project/v1"},
        {"format_version", !project.tempoChanges.empty() || !project.meterChanges.empty() ||
            std::ranges::any_of(project.tracks, [](const auto& track) {
                return track.vst3.id.isNotEmpty() || track.vst3Instrument.id.isNotEmpty() || track.soundFont.bank || track.sampler.source ||
                    std::ranges::any_of(track.drumSamples,[](const auto& pad){return pad.source!=nullptr;});
            }) ? 3 : 2},
        {"project_id", project.id},
        {"name", project.name}, {"revision", project.revision},
        {"editing", editing},
        {"master",masterSettings(project.master)},
        {"key_signature", project.keySignature},
        {"tempo_map", tempoMapVar(project)},
        {"time_signatures", timeSignaturesVar(project)},
        {"transport", transport}, {"tracks", array(tracks)}, {"clips", array(clips)},
        {"sections",project.sections.clone()}, {"markers",project.markers.clone()}, {"chords",project.chords.clone()}, {"selection",selection},
        {"undo_stack", array({})}, {"redo_stack", array({})},
    });
}

juce::var ReidomEngine::selectionVar() const {
    std::vector<juce::var> tracks;
    for (const auto& track : project_.tracks) {
        std::vector<juce::var> notes;
        for (const auto& clip : project_.clips) {
            if (clip.trackId != track.id)
                continue;
            for (const auto& note : clip.notes)
                notes.push_back(noteVar(note, track.id, clip.id));
        }
        tracks.push_back(object({
            {"track_id", track.id}, {"name", track.name}, {"role", track.role},
            {"instrument", track.instrument}, {"notes", array(notes)},
        }));
    }
    std::vector<juce::var> noteIds;
    for (const auto& id : project_.selectedNoteIds)
        noteIds.push_back(id);
    std::vector<juce::var> clipIds;
    for (const auto& id : project_.selectedClipIds)
        clipIds.push_back(id);
    std::vector<juce::var> trackIds;
    for (const auto& id : project_.selectedTrackIds)
        trackIds.push_back(id);
    return object({
        {"schema", "reidom-midi-selection/v1"},
        {"selection_id", "selection-" + juce::String(project_.revision)},
        {"project_id", project_.id}, {"revision", project_.revision},
        {"source", object({{"engine", "juce"}, {"project_id", project_.id}})},
        {"range", object({{"start_beats", project_.selectionStartBeat}, {"end_beats", project_.selectionEndBeat}})},
        {"tempo", project_.transport.tempo},
        {"time_signature", object({{"numerator",project_.numerator}, {"denominator",project_.denominator}})},
        {"tracks", array(tracks)}, {"selected_note_ids", array(noteIds)},
        {"selected_clip_ids", array(clipIds)}, {"selected_track_ids", array(trackIds)},
    });
}

juce::var ReidomEngine::clipVar(const Clip& clip) const {
    std::vector<juce::var> notes;
    for (const auto& note : clip.notes)
        notes.push_back(noteVar(note, clip.trackId, clip.id));
    return object({
        {"clip_id", clip.id}, {"track_id", clip.trackId}, {"name", clip.name},
        {"start_beats", clip.start}, {"duration_beats", clip.duration},
        {"loop_enabled", false},
        {"source_range", object({{"start_beats", clip.start}, {"end_beats", clip.start + clip.duration}})},
        {"notes", array(notes)},
    });
}

juce::var ReidomEngine::noteVar(const Note& note, const juce::String& trackId,
                         const juce::String& clipId) {
    return noteAttributes(object({
        {"note_id", note.id}, {"track_id", trackId}, {"clip_id", clipId},
        {"pitch", note.pitch}, {"start_beats", note.start},
        {"duration_beats", note.duration}, {"velocity", note.velocity}, {"channel",note.channel},
    }),note);
}

juce::var ReidomEngine::transportVar() const {
    const auto beat = playheadBeats_.load();
    return object({
        {"position", positionFromBeats(beat)}, {"position_beats",beat}, {"tempo", project_.transport.tempo},
        {"loop", project_.transport.loop}, {"punch", project_.transport.punch},
        {"loop_start_beats", project_.transport.loopStartBeat},
        {"loop_end_beats", project_.transport.loopEndBeat},
        {"metronome", project_.transport.metronome}, {"sync", project_.transport.sync},
        {"playing", playing_.load()}, {"recording", recording_.load()},
        {"record_track_id", recordingTarget_ ? recordingTarget_->trackId : juce::String{}},
        {"dropped_midi_notes", static_cast<juce::int64>(droppedMidiNotes_.load())},
    });
}

juce::var ReidomEngine::historyVar() const {
    return object({
        {"undo_available", !undo_.empty()}, {"redo_available", !redo_.empty()},
        {"undo_depth", static_cast<int>(undo_.size())},
        {"redo_depth", static_cast<int>(redo_.size())},
    });
}

juce::var ReidomEngine::commandLog() const {
    std::vector<juce::var> entries;
    int index = 1;
    for (const auto& record : log_) {
        entries.push_back(object({
            {"index", index++}, {"command_id", record.id}, {"source", record.source},
            {"type", record.type}, {"reason", record.reason},
            {"base_revision", record.baseRevision}, {"result_revision", record.resultRevision},
        }));
    }
    return object({
        {"project_id", project_.id}, {"revision", project_.revision},
        {"entries", array(entries)},
    });
}

double ReidomEngine::projectEnd() const {
    double result = 1.0;
    for (const auto& clip : project_.clips)
        result = std::max(result, clip.start + clip.duration);
    for (const auto& section : *project_.sections.getArray())
        result = std::max(result,doubleProperty(section,"start_beats")+doubleProperty(section,"duration_beats"));
    return result;
}

Track* ReidomEngine::findTrack(const juce::String& id) {
    const auto found = std::ranges::find(project_.tracks, id, &Track::id);
    return found == project_.tracks.end() ? nullptr : &*found;
}

Clip* ReidomEngine::findClip(const juce::String& id) {
    const auto found = std::ranges::find(project_.clips, id, &Clip::id);
    return found == project_.clips.end() ? nullptr : &*found;
}

void ReidomEngine::assignBool(const juce::var& source, const char* name, bool& destination) {
    if (!property(source, name).isVoid())
        destination = boolProperty(source, name, destination);
}

void ReidomEngine::pushUndo() {
    undo_.push_back(project_);
    redo_.clear();
}

void ReidomEngine::clearProjectHistory() {
    undo_.clear();
    redo_.clear();
    log_.clear();
}

juce::String ReidomEngine::colorForTrack(int index) {
    static const std::array colours{"#b8f547", "#45c6ef", "#ffae43", "#d58cff"};
    return colours[static_cast<size_t>(index) % colours.size()];
}

ProjectState ReidomEngine::demoProject() {
    ProjectState project;
    project.name = juce::String::fromUTF8("午夜公路 · 编曲草图");
    project.revision = 1;
    project.keySignature = "A minor";
    project.transport.tempo = 96.0;
    project.transport.loop = true;

    const std::array ids{"lead", "chords", "guitar", "bass", "drums", "pad"};
    const std::array names{
        juce::String::fromUTF8("主旋律 · 柔和合成器"),
        juce::String::fromUTF8("钢琴 · 和弦进行"),
        juce::String::fromUTF8("电吉他 · 间奏"),
        juce::String::fromUTF8("电贝斯 · 根音线条"),
        juce::String::fromUTF8("鼓组 · 基础律动"),
        juce::String::fromUTF8("氛围铺底 · 长音"),
    };
    const std::array roles{"lead", "harmony", "guitar", "bass", "drums", "pad"};
    const std::array instruments{
        "soft-synth-lead", "piano", "electric-guitar", "electric-bass", "drum-kit", "warm-pad"};

    for (int index = 0; index < static_cast<int>(ids.size()); ++index) {
        Track track;
        track.id = ids[static_cast<size_t>(index)];
        track.name = names[static_cast<size_t>(index)];
        track.role = roles[static_cast<size_t>(index)];
        track.instrument = instruments[static_cast<size_t>(index)];
        track.color = colorForTrack(index);
        track.volume = index == 4 ? 0.76 : index == 5 ? 0.58 : 0.72;
        track.pan = index == 2 ? 0.22 : index == 5 ? -0.18 : 0.0;
        if (index == 0) {
            track.effects.delayEnabled = true;
            track.effects.delayMix = 0.09f;
            track.effects.reverbEnabled = true;
            track.effects.reverbMix = 0.1f;
        } else if (index == 2) {
            track.effects.delayEnabled = true;
            track.effects.delayTimeMs = 310.0f;
            track.effects.delayMix = 0.1f;
        } else if (index == 3 || index == 4) {
            track.effects.compressorEnabled = true;
            track.effects.compressorThresholdDb = index == 4 ? -14.0f : -18.0f;
            track.effects.compressorRatio = index == 4 ? 4.0f : 3.0f;
            track.effects.eqEnabled = true;
            track.effects.lowGainDb = index == 3 ? 2.0f : 1.0f;
        } else if (index == 5) {
            track.effects.eqEnabled = true;
            track.effects.highGainDb = -2.0f;
            track.effects.reverbEnabled = true;
            track.effects.reverbRoomSize = 0.62f;
            track.effects.reverbMix = 0.2f;
        }
        project.tracks.push_back(track);

        Clip clip;
        clip.id = track.id + "-clip-1";
        clip.trackId = track.id;
        clip.name = track.name;
        clip.start = index == 2 ? 16.0 : 0.0;
        clip.duration = index == 2 ? 8.0 : 32.0;
        if (index == 2)
            clip.name = juce::String::fromUTF8("间奏吉他");
        const auto addNote = [&](int pitch, double start, double duration, int velocity) {
            clip.notes.push_back({newId("note"), pitch, start, duration, velocity});
        };

        if (index == 0) {
            const std::array melody{69, 72, 76, 74, 72, 69, 67, 64, 69, 72, 76, 79, 76, 74, 72, 69};
            for (int step = 0; step < 32; ++step)
                addNote(melody[static_cast<size_t>(step % melody.size())], step, step % 4 == 3 ? 0.9 : 0.72,
                        82 + (step % 5) * 3);
        } else if (index == 1 || index == 5) {
            const std::array<std::array<int, 4>, 4> chords{{
                {{57, 60, 64, 67}}, {{53, 57, 60, 64}}, {{55, 59, 62, 65}}, {{48, 52, 55, 62}},
            }};
            for (int chordIndex = 0; chordIndex < 8; ++chordIndex) {
                const auto& chord = chords[static_cast<size_t>(chordIndex % chords.size())];
                for (const auto pitch : chord)
                    addNote(pitch + (index == 5 ? 12 : 0), chordIndex * 4.0, index == 5 ? 7.8 : 3.8,
                            index == 5 ? 54 : 74 + chordIndex % 3 * 3);
            }
        } else if (index == 2) {
            const std::array<std::array<int, 4>, 4> shapes{{
                {{64, 67, 72, 76}}, {{64, 69, 72, 77}}, {{62, 65, 67, 71}}, {{62, 67, 72, 76}},
            }};
            for (int chordIndex = 0; chordIndex < 2; ++chordIndex) {
                const auto& shape = shapes[static_cast<size_t>(chordIndex % shapes.size())];
                for (int step = 0; step < 8; ++step)
                    addNote(shape[static_cast<size_t>(step % shape.size())], 16.0 + chordIndex * 4.0 + step * 0.5,
                            0.38, 66 + (step % 4) * 4);
            }
        } else if (index == 3) {
            const std::array roots{45, 41, 43, 36};
            for (int chordIndex = 0; chordIndex < 8; ++chordIndex) {
                const auto root = roots[static_cast<size_t>(chordIndex % roots.size())];
                addNote(root, chordIndex * 4.0, 1.7, 88);
                addNote(root + 7, chordIndex * 4.0 + 2.0, 1.55, 78);
            }
        } else {
            for (int beat = 0; beat < 32; ++beat) {
                addNote(42, beat, 0.18, beat % 4 == 0 ? 86 : 66);
                addNote(42, beat + 0.5, 0.16, 58);
                if (beat % 4 == 0 || beat % 4 == 2)
                    addNote(36, beat, 0.22, beat % 4 == 0 ? 102 : 88);
                if (beat % 4 == 1 || beat % 4 == 3)
                    addNote(38, beat, 0.2, 96);
            }
        }
        project.clips.push_back(std::move(clip));
    }
    return project;
}

juce::var ReidomEngine::ok(juce::var result) {
    return object({{"ok", true}, {"result", std::move(result)}});
}

juce::var ReidomEngine::error(const juce::String& code, const juce::String& message) {
    return object({
        {"ok", false},
        {"error", object({{"code", code}, {"message", message}})},
    });
}

}  // namespace reidom::engine
