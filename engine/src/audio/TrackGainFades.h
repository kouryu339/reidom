#pragma once
#include <juce_core/juce_core.h>
#include <algorithm>
#include <iterator>
#include <optional>
#include <vector>

namespace reidom::audio {
struct TrackGainFade {
    double start = 0.0, end = 0.0;
    bool fadeIn = true;
};

juce::var gainFadesVar(const std::vector<TrackGainFade>&);
std::optional<juce::String> readGainFades(const juce::var&, std::vector<TrackGainFade>&);

inline double gainAt(const std::vector<TrackGainFade>& fades, double beat) noexcept {
    if (fades.empty()) return 1.0;
    const auto found = std::upper_bound(fades.begin(), fades.end(), beat,
        [](double position, const auto& fade) { return position < fade.start; });
    if (found == fades.begin()) return 1.0;
    const auto& fade = *std::prev(found);
    if (beat >= fade.end) return 1.0;
    const auto mix = (beat - fade.start) / (fade.end - fade.start);
    return fade.fadeIn ? mix : 1.0 - mix;
}
}  // namespace reidom::audio
