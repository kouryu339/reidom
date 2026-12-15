#pragma once
#include <juce_core/juce_core.h>
#include <optional>

namespace reidom::engine {
// Metadata only: changing a section never moves or stretches its notes.
bool validSignature(int numerator, int denominator);
juce::var songKeyOptions();
std::optional<juce::String> validateSections(const juce::var &sections);
std::optional<juce::String> validateMarkers(const juce::var &markers);
std::optional<juce::String> validateChords(const juce::var &chords);
} // namespace reidom::engine
