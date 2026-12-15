#include "TrackGainPoints.h"
#include "../protocol/JsonUtils.h"
#include <cmath>

namespace reidom::audio {
juce::var gainPointsVar(const std::vector<TrackGainPoint>& points) {
    std::vector<juce::var> result;
    result.reserve(points.size());
    for (const auto& point : points)
        result.push_back(engine::object({{"beat", point.beat}, {"gain", point.gain}}));
    return engine::array(result);
}

std::optional<juce::String> readGainPoints(const juce::var& value, std::vector<TrackGainPoint>& dest) {
    const auto* items = value.getArray();
    if (!items || static_cast<std::size_t>(items->size()) > kTrackGainPointLimit)
        return "Expected at most 256 volume automation points";
    std::vector<TrackGainPoint> points;
    points.reserve(static_cast<std::size_t>(items->size()));
    auto number = [](const juce::var& field) {
        return (field.isInt() || field.isInt64() || field.isDouble()) ? static_cast<double>(field) : -1.0;
    };
    for (const auto& item : *items) {
        const auto beat = number(engine::property(item, "beat"));
        const auto gain = number(engine::property(item, "gain"));
        if (!std::isfinite(beat) || beat < 0 || beat > 100000 || !std::isfinite(gain) || gain < 0 || gain > 1.5)
            return "Invalid beat or gain for volume automation";
        points.push_back({beat, gain});
    }
    std::ranges::sort(points, {}, &TrackGainPoint::beat);
    for (std::size_t i = 1; i < points.size(); ++i)
        if (points[i - 1].beat == points[i].beat) return "Volume automation points must use different beats";
    dest = std::move(points);
    return std::nullopt;
}

std::optional<juce::String> insertGainPointTime(std::vector<TrackGainPoint>& points, double beat, double length) {
    if (points.empty() || points.back().beat < beat) return std::nullopt;
    const auto first = std::lower_bound(points.begin(), points.end(), beat,
        [](const auto& point, double position) { return point.beat < position; });
    const bool exact = first->beat == beat;
    if (points.back().beat + length > 100000 || points.size() + (exact ? 1 : 2) > kTrackGainPointLimit)
        return "Volume automation would exceed the timeline or point limit";
    const auto boundary = gainAt(points, beat);
    const auto index = static_cast<std::size_t>(std::distance(points.begin(), first));
    for (auto it = first; it != points.end(); ++it) it->beat += length;
    points.insert(points.begin() + index, {beat, boundary});
    if (!exact) points.insert(points.begin() + index + 1, {beat + length, boundary});
    return std::nullopt;
}
} // namespace reidom::audio
