#pragma once

#include <juce_core/juce_core.h>

namespace reidom::audio {
int runVst3Worker(const juce::File& request, const juce::File& result);
}
