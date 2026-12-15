#pragma once

#include <juce_audio_processors/juce_audio_processors.h>

namespace reidom::audio {
inline juce::String vst3ClassKey(const juce::PluginDescription& description) {
    const auto uid=description.uniqueId ? description.uniqueId : description.deprecatedUid;
    // JUCE's catalog identifier includes the installed path hash. A project
    // must instead reconnect to the same class when its bundle moves.
    return "VST3:" + juce::String::toHexString(uid) + ":" + description.manufacturerName + ":" + description.name;
}
}
