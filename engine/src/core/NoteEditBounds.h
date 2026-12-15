#pragma once

#include <algorithm>
#include <utility>

#include "EngineTypes.h"

namespace reidom::engine {

inline constexpr double kMinimumNoteBeats = 0.03125;
inline constexpr std::size_t kProjectNoteLimit = 65536;

// Zero is always legal. Imported or non-destructively trimmed notes may
// already cross a boundary; edits can bring them back, not push them farther out.
struct NoteEditBounds {
    double firstMove = -100000.0, lastMove = 100000.0;
    double shortestResize = -100000.0, longestResize = 100000.0;
    int down = -127, up = 127;

    void include(const Clip& clip, const Note& note) {
        const auto room = clip.start + clip.duration - note.start - note.duration;
        firstMove = std::max(firstMove, std::min(0.0, clip.start - note.start));
        lastMove = std::min(lastMove, std::max(0.0, room));
        shortestResize = std::max(shortestResize, std::min(0.0, kMinimumNoteBeats - note.duration));
        longestResize = std::min(longestResize, std::max(0.0, room));
        down = std::max(down, -note.pitch);
        up = std::min(up, 127 - note.pitch);
    }
};

}  // namespace reidom::engine
