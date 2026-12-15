#pragma once

#include <juce_audio_devices/juce_audio_devices.h>
#include <juce_core/juce_core.h>

#include <atomic>
#include <optional>
#include <vector>

namespace reidom::audio {

juce::var describeDeviceSettings(juce::AudioDeviceManager& manager, bool followSystem, const juce::String& audioError);

std::optional<juce::String> updateAudioOutput(
    juce::AudioDeviceManager& manager,
    const juce::String& requestedOutput,
    bool followSystem,
    std::atomic_bool& plannedSwitch,
    double sampleRate = 0,
    int bufferSize = 0);
void configureMidiInputs(juce::AudioDeviceManager& manager, const std::vector<juce::String>& enabledMidiInputIds);

}  // namespace reidom::audio
