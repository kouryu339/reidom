#pragma once
#include <juce_core/juce_core.h>

namespace reidom::audio {
bool isLocalSource(const juce::String& id);
juce::File soundDirectory();
juce::var listLocalSounds();
juce::var importLocalSource(const juce::String& path); // throws juce::String on invalid input
juce::var inspectSoundBank(const juce::MemoryBlock& bytes);
juce::String localSourceId(const juce::MemoryBlock& bytes);
}
