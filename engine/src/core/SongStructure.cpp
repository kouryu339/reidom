#include "SongStructure.h"
#include "ReidomEngine.h"
#include "ProjectTiming.h"
#include <cmath>
#include <set>

namespace reidom::engine {
bool validSignature(int n, int d) {
    return n >= 1 && n <= 32 && d >= 1 && d <= 32 && (d & (d - 1)) == 0;
}
juce::var songKeyOptions() {
    juce::Array<juce::var> keys;
    keys.add("unknown");
    for (const auto* note : {"C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"}) {
        keys.add(juce::String(note) + " major");
        keys.add(juce::String(note) + " minor");
    }
    return juce::var(keys);
}
namespace {
std::optional<juce::String> validate(const juce::var &values, bool sections) {
    if (!values.isArray() || values.getArray()->size() > 256)
        return "Expected an array, maximum 256 entries";
    std::set<juce::String> ids;
    double previousEnd = -1.0;
    for (const auto &value : *values.getArray()) {
        const auto id = stringProperty(value, "id");
        const auto name = stringProperty(value, "name");
        const auto start = doubleProperty(value, "start_beats", -1);
        const auto duration = doubleProperty(value, "duration_beats", -1);
        if (!value.isObject() || id.isEmpty() || id.length() > 80 || !ids.insert(id).second ||
            name.trim().isEmpty() || name.length() > 80 || !std::isfinite(start) || start < 0 ||
            start > 100000)
            return "Invalid or duplicate section/marker identity, name or start";
        for (const auto &field : value.getDynamicObject()->getProperties())
            if (!juce::StringArray{"id", "name", "start_beats", "duration_beats"}.contains(
                    field.name.toString()) ||
                (!sections && field.name == juce::Identifier("duration_beats")))
                return "Unknown section/marker field";
        if (start < previousEnd - 1e-9)
            return "Sections/markers must be ordered; sections cannot overlap";
        if (sections &&
            (!std::isfinite(duration) || duration < 0.03125 || start + duration > 100000))
            return "Invalid section duration";
        previousEnd = sections ? start + duration : start;
    }
    return std::nullopt;
}
} // namespace
std::optional<juce::String> validateSections(const juce::var &values) {
    return validate(values, true);
}
std::optional<juce::String> validateMarkers(const juce::var &values) {
    return validate(values, false);
}
std::optional<juce::String> validateChords(const juce::var &values) {
    if (auto failure = validate(values, true)) return failure;
    for (const auto& chord : *values.getArray()) {
        const auto name = property(chord, "name");
        if (!name.isString() || name.toString().length() > 32)
            return "Chord labels must use 1–32 characters";
    }
    return std::nullopt;
}
std::optional<juce::String> ReidomEngine::setSongStructure(const juce::var &payload) {
    const auto key = property(payload, "key_signature");
    if (!key.isVoid() && (!key.isString() || !songKeyOptions().getArray()->contains(key)))
        return "Unknown song key";
    auto sections = property(payload, "sections"), markers = property(payload, "markers");
    const auto chords = property(payload, "chords");
    const auto n = intProperty(payload, "numerator", project_.numerator);
    const auto d = intProperty(payload, "denominator", project_.denominator);
    if (!validSignature(n, d))
        return "Unsupported time signature";
    if (!sections.isVoid()) {
        if (auto error = validateSections(sections))
            return error;
    }
    if (!markers.isVoid()) {
        if (auto error = validateMarkers(markers))
            return error;
    }
    if (!chords.isVoid())
        if (auto failure = validateChords(chords)) return failure;
    const auto oldNumerator = project_.numerator, oldDenominator = project_.denominator;
    project_.numerator = n;
    project_.denominator = d;
    if (auto failure = readProjectTiming(property(payload,"tempo_map"),property(payload,"time_signatures"),project_)) {
        project_.numerator=oldNumerator; project_.denominator=oldDenominator;
        return failure;
    }
    if (!key.isVoid()) project_.keySignature = key.toString();
    if (!sections.isVoid())
        project_.sections = sections.clone();
    if (!markers.isVoid())
        project_.markers = markers.clone();
    if (!chords.isVoid())
        project_.chords = chords.clone();
    return std::nullopt;
}
} // namespace reidom::engine
