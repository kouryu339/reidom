#include "TrackGainFades.h"
#include "../protocol/JsonUtils.h"
#include <cmath>
#include <utility>

namespace reidom::audio {
juce::var gainFadesVar(const std::vector<TrackGainFade>& fades) {
    std::vector<juce::var> entries;
    entries.reserve(fades.size());
    for (const auto& fade : fades)
        entries.push_back(engine::object({{"start_beats", fade.start}, {"end_beats", fade.end},
                                         {"direction", fade.fadeIn ? "in" : "out"}}));
    return engine::array(entries);
}

std::optional<juce::String> readGainFades(const juce::var& value, std::vector<TrackGainFade>& dest) {
    const auto* items = value.getArray();
    if (!items || items->size() > 256) return "Expected at most 256 track fades";
    auto time = [](const juce::var& item, const char* key) {
        const auto field = engine::property(item, key);
        return (field.isInt() || field.isDouble() || field.isInt64()) ? static_cast<double>(field) : -1.0;
    };
    std::vector<TrackGainFade> parsed;
    parsed.reserve(static_cast<std::size_t>(items->size()));
    for (const auto& item : *items) {
        const auto start = time(item, "start_beats"), end = time(item, "end_beats");
        const auto direction = engine::stringProperty(item, "direction");
        if (!std::isfinite(start) || !std::isfinite(end) || start < 0 ||
            end - start < 0.03125 || end > 100000 || (direction != "in" && direction != "out"))
            return "Invalid track fade range or direction";
        parsed.push_back({start, end, direction == "in"});
    }
    std::sort(parsed.begin(), parsed.end(), [](const auto& a, const auto& b) { return a.start < b.start; });
    for (std::size_t i = 1; i < parsed.size(); ++i)
        if (parsed[i].start < parsed[i - 1].end) return "Track fade ranges cannot overlap";
    dest = std::move(parsed);
    return std::nullopt;
}
}  // namespace reidom::audio
