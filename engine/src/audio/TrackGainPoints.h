#pragma once
#include <juce_core/juce_core.h>
#include <algorithm>
#include <iterator>
#include <optional>
#include <vector>

namespace reidom::audio {
inline constexpr std::size_t kTrackGainPointLimit = 256;
struct TrackGainPoint { double beat = 0.0, gain = 1.0; };

juce::var gainPointsVar(const std::vector<TrackGainPoint>&);
std::optional<juce::String> readGainPoints(const juce::var&, std::vector<TrackGainPoint>&);
std::optional<juce::String> insertGainPointTime(std::vector<TrackGainPoint>&, double beat, double length);

inline double gainAt(const std::vector<TrackGainPoint>& points, double beat) noexcept {
    if (points.empty()) return 1.0;
    const auto right = std::upper_bound(points.begin(), points.end(), beat,
        [](double position, const auto& point) { return position < point.beat; });
    if (right == points.end()) return points.back().gain;
    const auto left = right == points.begin() ? TrackGainPoint{} : *std::prev(right);
    if (beat <= left.beat) return left.gain;
    return left.gain + (right->gain - left.gain) * ((beat - left.beat) / (right->beat - left.beat));
}
} // namespace reidom::audio
