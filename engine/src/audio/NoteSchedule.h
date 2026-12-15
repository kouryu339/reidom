#pragma once
#include <algorithm>
#include <cstddef>
#include <utility>
#include <vector>

namespace reidom::audio {
// Notes are sorted by start; prefix ends are monotonic even for overlapping notes.
// Resolve a block window once instead of scanning every song note for every sample.
template <typename Notes>
std::pair<std::size_t, std::size_t>
noteWindow(const Notes &notes, const std::vector<double> &prefixEnds, double begin, double end) {
    const auto last =
        std::lower_bound(notes.begin(), notes.end(), end,
                         [](const auto &note, double beat) { return note.startBeat < beat; });
    const auto first = std::upper_bound(prefixEnds.begin(), prefixEnds.end(), begin);
    const auto finish = static_cast<std::size_t>(last - notes.begin());
    return {std::min(finish, static_cast<std::size_t>(first - prefixEnds.begin())), finish};
}
} // namespace reidom::audio
