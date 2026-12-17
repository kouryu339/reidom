#pragma once
#include "NoteEditBounds.h"
#include <cmath>
#include <map>

namespace reidom::engine {
inline constexpr double kSplitTolerance = 1e-8;

inline juce::var noteAttributes(juce::var fields, const Note& note) {
    if (note.splitId.isNotEmpty()) fields.getDynamicObject()->setProperty("split_id", note.splitId);
    return audio::withPerformance(fields, note.performance);
}

struct SplitCopies {
    std::map<juce::String, juce::String> ids;
    void remap(Note& note) {
        if (note.splitId.isEmpty()) return;
        auto& id = ids[note.splitId];
        if (id.isEmpty()) id = note.id;
        note.splitId = id;
    }
};

inline bool sameArticulation(const Note& a, const Note& b) {
    return a.pitch == b.pitch && a.channel == b.channel && a.velocity == b.velocity &&
        (a.performance == b.performance || (a.performance && b.performance &&
         juce::JSON::toString(a.performance->json,true) == juce::JSON::toString(b.performance->json,true)));
}

// Only during snapshot preparation and export, never on the audio callback.
template<class Emit>
void forEachSoundingNote(const ProjectState& project, const juce::String& track, Emit emit) {
    struct Part { const Note* note; const Clip* clip; double start, end, limit; };
    std::vector<Part> parts;
    std::map<juce::String, std::vector<std::size_t>> groups;
    for (const auto& clip : project.clips) {
        if (clip.trackId != track) continue;
        const double limit = clip.start + clip.duration;
        for (const auto& note : clip.notes) {
            const double start = std::max(note.start, clip.start);
            const double end = std::min(note.start + note.duration, limit);
            if (end <= start) continue;
            if (note.splitId.isNotEmpty()) groups[note.splitId].push_back(parts.size());
            parts.push_back({&note,&clip,start,end,limit});
        }
    }
    for (auto& [id, indices] : groups) {
        std::ranges::sort(indices, {}, [&](auto i){ return parts[i].start; });
        auto head = indices.front();
        for (std::size_t i = 1; i < indices.size(); ++i) {
            auto& run = parts[head];
            auto& next = parts[indices[i]];
            if (std::abs(run.end-next.start) <= kSplitTolerance &&
                std::abs(run.limit-next.clip->start) <= kSplitTolerance &&
                sameArticulation(*run.note,*next.note)) {
                run.end = next.end;
                run.limit = next.limit;
                next.note = nullptr;
            } else {
                head = indices[i];
            }
        }
    }
    for (const auto& part : parts)
        if (part.note) emit(*part.note,*part.clip,part.start,part.end,part.limit);
}
} // namespace reidom::engine
