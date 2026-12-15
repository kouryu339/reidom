#pragma once
#include "EngineTypes.h"

namespace reidom::engine {
std::optional<TimelineMap> makeProjectTimeline(const ProjectState&);
std::optional<juce::String> readProjectTiming(const juce::var&, const juce::var&, ProjectState&);
juce::var tempoMapVar(const ProjectState&);
juce::var timeSignaturesVar(const ProjectState&);
}
