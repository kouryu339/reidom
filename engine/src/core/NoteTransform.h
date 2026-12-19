#pragma once
#include "EngineTypes.h"
namespace reidom::engine {
std::optional<juce::String> transformNotes(Clip&,const juce::var& ids,const juce::var& fields);
}
