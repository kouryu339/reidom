#include "ReidomEngine.h"
#include "NoteEditBounds.h"

#include <cmath>
#include <map>
#include <utility>

namespace reidom::engine {

namespace {
double number(const juce::var& item, const char* key) {
    const auto value = property(item, key);
    return (value.isInt() || value.isDouble() || value.isInt64())
        ? static_cast<double>(value) : -1.0;
}
bool integerIn(double value, int low, int high) {
    return std::isfinite(value) && std::trunc(value) == value && low <= value && value <= high;
}
}  // namespace

std::optional<juce::String> ReidomEngine::applyClipNoteTiming(const juce::var& payload) {
    auto* clip = findClip(stringProperty(payload, "clip_id"));
    const auto edits = property(payload, "edits");
    const auto* items = edits.getArray();
    if (!clip || !items || items->isEmpty() || items->size() > 4096)
        return "A timing update requires an existing clip and 1–4096 note edits";
    struct Update {
        double start; double duration; int velocity; int pitch;
        Note* note = nullptr;
        std::optional<audio::PerformancePtr> performance{};
    };
    std::map<juce::String, Update> accepted;
    const auto end = clip->start + clip->duration;
    for (const auto& item : *items) {
        const auto id = stringProperty(item, "note_id");
        const auto start = number(item, "start_beats");
        const auto duration = number(item, "duration_beats");
        const auto velocity = number(item, "velocity");
        const bool hasPitch = !property(item, "pitch").isVoid();
        const auto pitch = number(item, "pitch");
        if (!std::isfinite(start) || !std::isfinite(duration) || start < clip->start ||
            duration < kMinimumNoteBeats || start + duration > end + 1e-8 ||
            !integerIn(velocity, 1, 127) || (hasPitch && !integerIn(pitch, 0, 127)))
            return "Edits must fit the clip and use a valid velocity";
        if (id.isEmpty() || !accepted.emplace(id, Update{start, duration, static_cast<int>(velocity),
            hasPitch ? static_cast<int>(pitch) : -1}).second)
            return "Edits must reference unique notes in the selected clip";
        const auto perf = property(item,"performance");
        if (!perf.isVoid()) {
            auto& dest = accepted.at(id).performance;
            if (auto failure = audio::readPerformance(perf,dest.emplace())) return failure;
        }
    }
    std::size_t found = 0;
    for (auto& note : clip->notes) {
        const auto edit = accepted.find(note.id);
        if (edit == accepted.end()) continue;
        edit->second.note = &note;
        ++found;
    }
    if (found != accepted.size()) return "One or more notes do not belong to the selected clip";
    std::vector<Note> additions;
    const auto extras = property(payload, "additions");
    if (!extras.isVoid()) {
        const auto* entries = extras.getArray();
        if (!entries || entries->size() + items->size() > 4096) return "Invalid additional notes";
        std::size_t total = 0;
        for (const auto& current : project_.clips) total += current.notes.size();
        if (total + entries->size() > kProjectNoteLimit) return "The project note limit is reached";
        for (const auto& item : *entries) {
            const auto pitch = number(item, "pitch"), channel = number(item, "channel"), velocity = number(item, "velocity");
            const auto start = number(item, "start_beats"), duration = number(item, "duration_beats");
            if (!integerIn(pitch, 0, 127) || !integerIn(channel, 1, 16) || !integerIn(velocity, 1, 127) ||
                !std::isfinite(start) || !std::isfinite(duration) || start < clip->start ||
                duration < kMinimumNoteBeats || start + duration > end + 1e-8)
                return "Additional notes must fit the clip and use valid MIDI data";
            additions.push_back({newId("note"),static_cast<int>(pitch),start,duration,
                static_cast<int>(velocity),static_cast<int>(channel)});
            if (auto failure = audio::readPerformance(property(item,"performance"),additions.back().performance)) return failure;
        }
    }
    project_.selectedTrackIds = {clip->trackId};
    project_.selectedNoteIds.clear();
    project_.selectedClipIds.clear();
    for (const auto& [id, edit] : accepted) {
        edit.note->start = edit.start;
        edit.note->duration = edit.duration;
        edit.note->velocity = edit.velocity;
        if (edit.performance) edit.note->performance = *edit.performance;
        if (edit.pitch >= 0) edit.note->pitch = edit.pitch;
        project_.selectedNoteIds.push_back(id);
    }
    for (auto& note : additions) {
        project_.selectedNoteIds.push_back(note.id);
        clip->notes.push_back(std::move(note));
    }
    return std::nullopt;
}

}  // namespace reidom::engine
