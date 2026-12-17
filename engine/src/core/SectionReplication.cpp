#include "ReidomEngine.h"
#include "NoteEditBounds.h"
#include "SongStructure.h"
#include "SplitNotes.h"

#include <algorithm>
#include <cmath>
#include <utility>

namespace reidom::engine {

std::optional<juce::String> ReidomEngine::duplicateSongSection(const juce::var& payload) {
    const auto id = stringProperty(payload, "section_id");
    const auto count = doubleProperty(payload, "copies", 1.0);
    const auto rawCount = property(payload,"copies");
    if ((!rawCount.isVoid() && !rawCount.isInt() && !rawCount.isInt64() && !rawCount.isDouble()) ||
        !std::isfinite(count) || std::trunc(count) != count || count < 1 || count > 8)
        return "Section replication requires 1 to 8 copies";
    const auto copies = static_cast<std::size_t>(count);
    const auto& sections = *project_.sections.getArray();
    const auto source = std::find_if(sections.begin(), sections.end(),
        [&](const auto& section) { return stringProperty(section, "id") == id; });
    if (source == sections.end()) return "The original section was not found";
    if (static_cast<std::size_t>(sections.size()) + copies > 256)
        return "The project section limit is reached";
    const auto start = doubleProperty(*source, "start_beats");
    const auto duration = doubleProperty(*source, "duration_beats");
    const auto end = start + duration;
    const auto name = stringProperty(*source, "name");

    // Start at the next bar after all existing arranged content. Chord labels
    // do not extend playback, but must not be overlapped by the new labels.
    auto occupiedEnd = projectEnd();
    for (const auto& chord : *project_.chords.getArray())
        occupiedEnd = std::max(occupiedEnd, doubleProperty(chord, "start_beats") + doubleProperty(chord, "duration_beats"));
    const auto bar = project_.numerator * 4.0 / project_.denominator;
    const auto destination = std::ceil(occupiedEnd / bar) * bar;
    if (destination + duration * count > 100000)
        return "Copied sections would exceed the timeline limit";

    std::size_t existingNotes = 0, copiedNotes = 0;
    std::vector<Clip> phrase;
    for (const auto& clip : project_.clips) {
        existingNotes += clip.notes.size();
        const auto left = std::max(start, clip.start), right = std::min(end, clip.start + clip.duration);
        if (right - left < kMinimumNoteBeats) continue;
        Clip part;
        part.trackId = clip.trackId;
        part.name = clip.name;
        part.start = left - start;
        part.duration = right - left;
        for (const auto& original : clip.notes) {
            const auto a = std::max(left, original.start), b = std::min(right, original.start + original.duration);
            if (b - a < (original.splitId.isEmpty()?kMinimumNoteBeats:kSplitTolerance)) continue;
            auto note = original;
            note.start = a - start;
            note.duration = b - a;
            part.notes.push_back(std::move(note));
        }
        if (!part.notes.empty()) {
            copiedNotes += part.notes.size();
            phrase.push_back(std::move(part));
        }
    }
    if (phrase.empty()) return "This section has no MIDI notes to copy";
    if (project_.clips.size() + phrase.size() * copies > 2048 || existingNotes + copiedNotes * copies > kProjectNoteLimit)
        return "The copied section would exceed the project clip or note limit";

    const auto& originalChords = *project_.chords.getArray();
    auto newChords = project_.chords.clone();
    auto newSections = project_.sections.clone();
    for (std::size_t i = 0; i < copies; ++i) {
        const auto at = destination + duration * i;
        newSections.getArray()->add(object({{"id",newId("section")},{"name",name.substring(0,74) + " " + juce::String(static_cast<int>(i+2))},
                                          {"start_beats",at},{"duration_beats",duration}}));
        for (const auto& chord : originalChords) {
            const auto chordStart = doubleProperty(chord,"start_beats");
            const auto left = std::max(start,chordStart);
            const auto right = std::min(end,chordStart + doubleProperty(chord,"duration_beats"));
            if (right - left < kMinimumNoteBeats) continue;
            newChords.getArray()->add(object({{"id",newId("chord")},{"name",stringProperty(chord,"name")},
                {"start_beats",at + (left - start)},{"duration_beats",right-left}}));
        }
    }
    if (auto failure = validateChords(newChords)) return failure;
    if (auto failure = validateSections(newSections)) return failure;
    project_.selectedClipIds.clear();
    project_.selectedNoteIds.clear();
    project_.selectedTrackIds.clear();
    for (std::size_t i = 0; i < copies; ++i) {
        const auto at = destination + duration * i;
        SplitCopies splitCopies;
        for (auto clip : phrase) {
            clip.id = newId("clip");
            clip.start += at;
            for (auto& note : clip.notes) {
                note.id = newId("note");
                splitCopies.remap(note);
                note.start += at;
            }
            project_.selectedClipIds.push_back(clip.id);
            project_.clips.push_back(std::move(clip));
        }
    }
    project_.sections = std::move(newSections);
    project_.chords = std::move(newChords);
    project_.selectionStartBeat = destination;
    project_.selectionEndBeat = destination + duration * count;
    return std::nullopt;
}

}  // namespace reidom::engine
