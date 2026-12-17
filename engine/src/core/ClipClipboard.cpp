#include "ReidomEngine.h"

#include <algorithm>
#include <cmath>
#include <map>
#include "SplitNotes.h"
#include <set>
#include <utility>

namespace reidom::engine {

namespace {
constexpr int maxClips = 2048;
constexpr std::size_t maxNotes = 65536;

bool numberInRange(const juce::var& object, const char* key, double low, double high, bool integer = false) {
    const auto field = property(object, key);
    if (!field.isDouble() && !field.isInt() && !field.isInt64())
        return false;
    const auto number = static_cast<double>(field);
    return std::isfinite(number) && low <= number && number <= high &&
           (!integer || std::trunc(number) == number);
}

bool validTimes(const juce::var& value, double minimum = kMinimumNoteBeats) {
    return numberInRange(value, "start_beats", 0, 100000) &&
           numberInRange(value, "duration_beats", minimum, 100000);
}
}  // namespace

std::optional<juce::String> ReidomEngine::pasteClips(const juce::var& payload) {
    const auto value = property(payload, "clips");
    const auto* items = value.getArray();
    if (items == nullptr || items->isEmpty() || items->size() > maxClips)
        return "Paste requires clips within the project clip limit";
    const auto overwrite = property(payload, "overwrite");
    if (!overwrite.isVoid() && !overwrite.isBool()) return "Expected a boolean overwrite flag";

    std::size_t noteCount = 0;

    std::vector<Clip> clips;
    SplitCopies copies;
    clips.reserve(static_cast<std::size_t>(items->size()));
    for (const auto& item : *items) {
        Clip clip;
        clip.trackId = stringProperty(item, "track_id");
        clip.name = stringProperty(item, "name").substring(0, 80);
        if (findTrack(clip.trackId) == nullptr || !validTimes(item) || clip.name.trim().isEmpty())
            return "Pasted clip has an invalid track, name or time range";
        const auto notes = property(item, "notes");
        const auto* noteItems = notes.getArray();
        if (noteItems == nullptr || noteCount + noteItems->size() > maxNotes)
            return "Pasted clip has invalid notes or exceeds the project note limit";
        noteCount += noteItems->size();
        clip.id = newId("clip");
        clip.start = doubleProperty(item, "start_beats");
        clip.duration = doubleProperty(item, "duration_beats");
        clip.notes.reserve(static_cast<std::size_t>(noteItems->size()));
        for (const auto& note : *noteItems) {
            const auto splitId = stringProperty(note,"split_id");
            if (splitId.length()>80 || !validTimes(note,splitId.isEmpty()?kMinimumNoteBeats:kSplitTolerance) ||
                !numberInRange(note, "pitch", 0, 127, true) ||
                !numberInRange(note, "velocity", 1, 127, true) ||
                !numberInRange(note, "channel", 1, 16, true))
                return "Pasted note has invalid time or MIDI data";
            clip.notes.push_back({newId("note"), intProperty(note, "pitch"),
                doubleProperty(note, "start_beats"), doubleProperty(note, "duration_beats"),
                intProperty(note, "velocity"), intProperty(note, "channel")});
            clip.notes.back().splitId = splitId;
            copies.remap(clip.notes.back());
            if (auto failure = audio::readPerformance(property(note,"performance"),clip.notes.back().performance)) return failure;
        }
        clips.push_back(std::move(clip));
    }
    std::set<juce::String> replaced;
    if (boolProperty(payload, "overwrite")) {
        std::map<juce::String, std::vector<std::pair<double,double>>> spans;
        for (const auto& clip : clips)
            spans[clip.trackId].emplace_back(clip.start, clip.start + clip.duration);
        for (auto& [track, ranges] : spans) std::sort(ranges.begin(), ranges.end());
        for (const auto& clip : project_.clips) {
            const auto lane = spans.find(clip.trackId);
            if (lane == spans.end()) continue;
            const auto end = clip.start + clip.duration;
            auto through = clip.start;
            bool overlaps = false;
            for (const auto& [left, right] : lane->second) {
                if (right <= clip.start || left >= end) continue;
                overlaps = true;
                if (left <= through) through = std::max(through, right);
            }
            if (!overlaps) continue;
            if (through < end) return "Overwrite requires complete coverage; split the existing clip first";
            replaced.insert(clip.id);
        }
    }
    for (const auto& clip : project_.clips)
        if (!replaced.contains(clip.id)) noteCount += clip.notes.size();
    if (project_.clips.size() - replaced.size() + clips.size() > maxClips || noteCount > maxNotes)
        return "Paste exceeds the project clip or note limit";
    if (!replaced.empty())
        std::erase_if(project_.clips, [&](const Clip& clip){return replaced.contains(clip.id);});
    project_.selectedNoteIds.clear();
    project_.selectedClipIds.clear();
    for (auto& clip : clips) {
        project_.selectedClipIds.push_back(clip.id);
        project_.clips.push_back(std::move(clip));
    }
    return std::nullopt;
}

}  // namespace reidom::engine
