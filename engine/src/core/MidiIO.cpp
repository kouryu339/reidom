#include "ReidomEngine.h"
#include "SongStructure.h"
#include "NoteEditBounds.h"
#include "ProjectTiming.h"
#include <algorithm>
#include <cmath>
#include <iterator>
#include <map>
#include <variant>

namespace reidom::engine {
namespace {
struct ParsedMidi {
    ProjectState project;
    std::size_t noteCount = 0, eventCount = 0;
    bool unsupportedEvents = false, skippedSystemEvents = false;
};

struct MidiImportFailure { juce::String code, message; };

std::variant<ParsedMidi, MidiImportFailure> parseMidi(const juce::var& request, bool keepSongMap) {
    constexpr int maxEncodedBytes = (8 * 1024 * 1024 + 2) / 3 * 4;
    const auto encoded = stringProperty(request, "data_base64");
    if (encoded.length() > maxEncodedBytes)
        return MidiImportFailure{"midi_file_too_large", "MIDI must be no larger than 8 MiB"};
    juce::MemoryBlock bytes;
    juce::MemoryOutputStream decoded(bytes, false);
    if (!juce::Base64::convertFromBase64(decoded, encoded))
        return MidiImportFailure{"invalid_midi", "Invalid MIDI data"};
    decoded.flush();
    if (bytes.getSize() > 8 * 1024 * 1024)
        return MidiImportFailure{"midi_file_too_large", "MIDI must be no larger than 8 MiB"};
    juce::MemoryInputStream stream(bytes, false);
    juce::MidiFile midi;
    int fileType = 0;
    if (!midi.readFrom(stream, true, &fileType))
        return MidiImportFailure{"invalid_midi", "JUCE could not read this MIDI file"};
    if (fileType == 2 || midi.getTimeFormat() <= 0)
        return MidiImportFailure{"unsupported_midi_timing",
                     "SMPTE and asynchronous type-2 MIDI are not supported; convert to a "
                     "beat-based type-0/1 file first"};
    const auto ppq = static_cast<double>(midi.getTimeFormat());
    ParsedMidi parsed;
    auto& imported = parsed.project;
    imported.name = stringProperty(request, "file_name", "Imported MIDI");
    std::map<double,double> tempos;
    std::map<double,std::pair<int,int>> signatures;
    for (int t = 0; keepSongMap && t < midi.getNumTracks(); ++t) {
        const auto *sequence = midi.getTrack(t);
        for (int e = 0; e < sequence->getNumEvents(); ++e) {
            const auto &m = sequence->getEventPointer(e)->message;
            const auto when = m.getTimeStamp() / ppq;
            if (m.isTempoMetaEvent()) {
                const auto bpm = 60.0 / m.getTempoSecondsPerQuarterNote();
                if (!std::isfinite(bpm) || bpm < 20 || bpm > 300)
                    return MidiImportFailure{"unsupported_midi_tempo",
                                 "MIDI tempo must be between 20 and 300 BPM"};
                const auto [at, inserted] = tempos.emplace(when,bpm);
                if ((!inserted && std::abs(at->second-bpm) > 0.001) || tempos.size()>512)
                    return MidiImportFailure{"invalid_timeline_map","Conflicting or excessive MIDI tempo events"};
            }
            if (m.isTimeSignatureMetaEvent()) {
                int n = 4, d = 4;
                m.getTimeSignatureInfo(n, d);
                if (!validSignature(n, d))
                    return MidiImportFailure{"invalid_midi_signature", "Unsupported MIDI time signature"};
                const auto [at, inserted] = signatures.emplace(when,std::pair{n,d});
                if ((!inserted && at->second!=std::pair{n,d}) || signatures.size()>512)
                    return MidiImportFailure{"invalid_timeline_map","Conflicting or excessive MIDI time signatures"};
            }
            if (m.isTextMetaEvent() && m.getMetaEventType() == 6) {
                const auto name = m.getTextFromTextMetaEvent().trim().substring(0, 80);
                imported.markers.getArray()->add(object({{"id", newId("marker")},
                                                         {"name", name.isEmpty() ? "Marker" : name},
                                                         {"start_beats", m.getTimeStamp() / ppq}}));
            }
        }
    }
    for (const auto& [beat,bpm] : tempos) {
        if (beat==0) imported.transport.tempo=bpm;
        else imported.tempoChanges.push_back({beat,bpm});
    }
    for (const auto& [beat,meter] : signatures) {
        if (beat==0) { imported.numerator=meter.first; imported.denominator=meter.second; }
        else imported.meterChanges.push_back({beat,meter.first,meter.second});
    }
    if (!makeProjectTimeline(imported)) return MidiImportFailure{"invalid_timeline_map","MIDI time signatures must change at bar starts"};
    for (int t = 0; t < midi.getNumTracks(); ++t) {
        const auto *sequence = midi.getTrack(t);
        Track track;
        track.id = newId("track");
        track.name = "MIDI " + juce::String(t + 1);
        Clip clip;
        clip.id = newId("clip");
        clip.trackId = track.id;
        for (int e = 0; e < sequence->getNumEvents(); ++e) {
            const auto *holder = sequence->getEventPointer(e);
            const auto &m = holder->message;
            if (m.isTrackNameEvent())
                track.name = m.getTextFromTextMetaEvent().substring(0, 80);
            if (m.isNoteOn()) {
                if (++parsed.noteCount > kProjectNoteLimit) return MidiImportFailure{"note_budget_exceeded","MIDI contains more than 65536 notes"};
                const auto start = m.getTimeStamp() / ppq;
                const auto duration =
                    holder->noteOffObject
                        ? std::max(0.03125, (holder->noteOffObject->message.getTimeStamp() -
                                             m.getTimeStamp()) /
                                                ppq)
                        : 0.25;
                clip.notes.push_back({newId("note"), m.getNoteNumber(), start, duration,
                                      static_cast<int>(m.getVelocity()), m.getChannel()});
                clip.duration = std::max(clip.duration, start + duration);
            } else if (!m.isNoteOff() && !m.isMetaEvent() && !m.isSysEx()) {
                if (!m.isPitchWheel() && !m.isController() && !m.isProgramChange() &&
                    !m.isAftertouch() && !m.isChannelPressure()) {
                    parsed.skippedSystemEvents = true;
                    continue;
                }
                if (++parsed.eventCount > 65536)
                    return MidiImportFailure{"midi_event_budget","MIDI contains too many controller events"};
                const auto playable = m.isPitchWheel() || m.isChannelPressure() ||
                    (m.isController() && (m.getControllerNumber() == 64 || m.getControllerNumber() == 11 || m.getControllerNumber() == 1));
                parsed.unsupportedEvents |= !playable;
                if (m.isController() && m.getControllerNumber() == 64 && m.getControllerValue() < 64)
                    clip.duration = std::max(clip.duration, m.getTimeStamp() / ppq);
                track.midiEvents.getArray()->add(
                    object({{"start_beats", m.getTimeStamp() / ppq},
                            {"data_base64",
                             juce::Base64::toBase64(m.getRawData(),
                                                    static_cast<size_t>(m.getRawDataSize()))}}));
            }
        }
        clip.name = track.name;
        if (!clip.notes.empty() || !track.midiEvents.getArray()->isEmpty()) {
            imported.tracks.push_back(std::move(track));
            if (imported.tracks.size() > kMaxRealtimeTracks)
                return MidiImportFailure{"track_budget_exceeded", "MIDI has more than 64 tracks; split the file first"};
            if (!clip.notes.empty())
                imported.clips.push_back(std::move(clip));
        }
    }
    if (imported.tracks.empty())
        return MidiImportFailure{"empty_midi", "MIDI contains no playable tracks"};
    std::sort(imported.markers.getArray()->begin(), imported.markers.getArray()->end(),
              [](const auto &a, const auto &b) {
                  return doubleProperty(a, "start_beats") < doubleProperty(b, "start_beats");
              });
    if (auto failure = validateMarkers(imported.markers))
        return MidiImportFailure{"invalid_midi_markers", *failure};
    return parsed;
}
} // namespace

juce::var ReidomEngine::importMidi(const juce::var& request) {
    auto result = parseMidi(request, true);
    if (auto* failure = std::get_if<MidiImportFailure>(&result)) return error(failure->code, failure->message);
    auto& parsed = std::get<ParsedMidi>(result);
    auto& imported = parsed.project;
    imported.revision = project_.revision + 1;
    for (std::size_t index = 0; index < imported.tracks.size(); ++index)
        imported.tracks[index].color = colorForTrack(static_cast<int>(index));
    project_ = std::move(imported);
    ++editEpoch_;
    clearProjectHistory();
    resetTransport();
    rebuildAudioSnapshot();
    auto bundle = snapshotBundle();
    std::vector<juce::var> warnings;
    if (parsed.unsupportedEvents)
        warnings.emplace_back("Additional controller/program events were preserved for MIDI export but are not synthesized");
    if (parsed.skippedSystemEvents)
        warnings.emplace_back("Non-channel system events were skipped");
    bundle.getDynamicObject()->setProperty(
        "import_report",
        object({{"warnings", array(warnings)}, {"system_events_skipped", parsed.skippedSystemEvents}}));
    return ok(bundle);
}

std::optional<juce::String> ReidomEngine::appendMidiTracks(const juce::var& payload) {
    constexpr double maxBeat = 100000;
    const auto position = property(payload, "start_beats");
    const auto start = doubleProperty(payload, "start_beats", -1);
    if ((!position.isInt() && !position.isInt64() && !position.isDouble()) ||
        !std::isfinite(start) || start < 0 || start > maxBeat)
        return "Invalid MIDI insertion position";
    auto result = parseMidi(payload, false);
    if (auto* failure = std::get_if<MidiImportFailure>(&result)) return failure->message;
    auto& parsed = std::get<ParsedMidi>(result);
    auto& imported = parsed.project;
    if (project_.tracks.size() + imported.tracks.size() > kMaxRealtimeTracks ||
        project_.clips.size() + imported.clips.size() > 2048)
        return "These MIDI tracks would exceed the project track or clip limit";
    auto noteCount = parsed.noteCount, eventCount = parsed.eventCount;
    for (const auto& clip : project_.clips) noteCount += clip.notes.size();
    for (const auto& track : project_.tracks)
        if (const auto* events = track.midiEvents.getArray()) eventCount += static_cast<std::size_t>(events->size());
    if (noteCount > kProjectNoteLimit || eventCount > 65536)
        return "These MIDI tracks would exceed the project note or controller limit";

    std::size_t trackIndex = project_.tracks.size();
    for (auto& track : imported.tracks) {
        track.color = colorForTrack(static_cast<int>(trackIndex++));
        for (auto& event : *track.midiEvents.getArray()) {
            const auto at = doubleProperty(event, "start_beats") + start;
            if (!std::isfinite(at) || at > maxBeat) return "MIDI controller event is beyond the project timeline";
            event.getDynamicObject()->setProperty("start_beats", at);
        }
    }
    for (auto& clip : imported.clips) {
        if (!std::isfinite(start + clip.duration) || start + clip.duration > maxBeat)
            return "MIDI clip is beyond the project timeline";
        clip.start = start;
        // Notes and track controller events both use absolute project beats.
        for (auto& note : clip.notes) note.start += start;
    }
    project_.selectedTrackIds.clear();
    for (const auto& track : imported.tracks) project_.selectedTrackIds.push_back(track.id);
    project_.selectedNoteIds.clear();
    project_.selectedClipIds.clear();
    project_.selectionStartBeat = project_.selectionEndBeat = 0;
    project_.tracks.insert(project_.tracks.end(), std::make_move_iterator(imported.tracks.begin()),
                           std::make_move_iterator(imported.tracks.end()));
    project_.clips.insert(project_.clips.end(), std::make_move_iterator(imported.clips.begin()),
                          std::make_move_iterator(imported.clips.end()));
    return std::nullopt;
}

juce::var ReidomEngine::exportMidi() const {
    juce::MidiFile midi;
    constexpr int ppq = 960;
    midi.setTicksPerQuarterNote(ppq);
    juce::MidiMessageSequence conductor;
    conductor.addEvent(juce::MidiMessage::tempoMetaEvent(
        static_cast<int>(std::lround(60000000.0 / project_.transport.tempo))));
    conductor.addEvent(
        juce::MidiMessage::timeSignatureMetaEvent(project_.numerator, project_.denominator));
    for (const auto& point : project_.tempoChanges)
        conductor.addEvent(juce::MidiMessage::tempoMetaEvent(static_cast<int>(std::lround(60000000.0 / point.bpm))),point.beat*ppq);
    for (const auto& point : project_.meterChanges)
        conductor.addEvent(juce::MidiMessage::timeSignatureMetaEvent(point.numerator,point.denominator),point.beat*ppq);
    for (const auto &marker : *project_.markers.getArray())
        conductor.addEvent(juce::MidiMessage::textMetaEvent(6, stringProperty(marker, "name")),
                           doubleProperty(marker, "start_beats") * ppq);
    midi.addTrack(conductor);
    for (const auto &track : project_.tracks) {
        juce::MidiMessageSequence sequence;
        sequence.addEvent(juce::MidiMessage::textMetaEvent(3, track.name));
        for (const auto &clip : project_.clips) {
            if (clip.trackId != track.id)
                continue;
            for (const auto &note : clip.notes) {
                const auto start = std::max(note.start, clip.start);
                const auto end = std::min(note.start + note.duration, clip.start + clip.duration);
                if (end <= start)
                    continue;
                sequence.addEvent(juce::MidiMessage::noteOn(
                                      note.channel, note.pitch,
                                      static_cast<juce::uint8>(std::clamp(note.velocity, 1, 127))),
                                  start * ppq);
                sequence.addEvent(juce::MidiMessage::noteOff(note.channel, note.pitch), end * ppq);
            }
        }
        for (const auto &event : *track.midiEvents.getArray()) {
            juce::MemoryBlock bytes;
            juce::MemoryOutputStream output(bytes, false);
            const auto valid =
                juce::Base64::convertFromBase64(output, stringProperty(event, "data_base64"));
            output.flush();
            if (valid && bytes.getSize() > 0 && bytes.getSize() <= 3)
                sequence.addEvent(
                    juce::MidiMessage(bytes.getData(), static_cast<int>(bytes.getSize())),
                    doubleProperty(event, "start_beats") * ppq);
        }
        sequence.updateMatchedPairs();
        midi.addTrack(sequence);
    }
    juce::MemoryOutputStream output;
    if (!midi.writeTo(output))
        return error("midi_export_failed", "Could not encode MIDI");
    return ok(
        object({{"file_name", project_.name + ".mid"},
                {"data_base64", juce::Base64::toBase64(output.getData(), output.getDataSize())}}));
}
} // namespace reidom::engine
