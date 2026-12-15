#include "DeviceSettings.h"

#include <algorithm>
#include <initializer_list>
#include <utility>

namespace reidom::audio {
namespace {

juce::var object(std::initializer_list<std::pair<juce::Identifier, juce::var>> values) {
    auto* result = new juce::DynamicObject();
    for (const auto& [name, value] : values)
        result->setProperty(name, value);
    return juce::var(result);
}

juce::var array(const std::vector<juce::var>& values) {
    juce::Array<juce::var> result;
    for (const auto& value : values)
        result.add(value);
    return juce::var(result);
}

}  // namespace

juce::var describeDeviceSettings(juce::AudioDeviceManager& manager, bool followSystem, const juce::String& audioError) {
    std::vector<juce::var> outputDevices;
    if (auto* type = manager.getCurrentDeviceTypeObject()) {
        type->scanForDevices();
        for (const auto& name : type->getDeviceNames(false))
            outputDevices.push_back(object({{"type", type->getTypeName()}, {"name", name}}));
    }

    std::vector<juce::var> midiInputs;
    for (const auto& device : juce::MidiInput::getAvailableDevices()) {
        midiInputs.push_back(object({
            {"id", device.identifier},
            {"name", device.name},
            {"enabled", manager.isMidiInputDeviceEnabled(device.identifier)},
        }));
    }

    std::vector<juce::var> sampleRates;
    std::vector<juce::var> bufferSizes;
    auto currentOutput = juce::String{};
    auto currentType = manager.getCurrentAudioDeviceType();
    auto currentSampleRate = 0.0;
    auto currentBufferSize = 0;
    if (auto* device = manager.getCurrentAudioDevice()) {
        currentOutput = device->getName();
        currentSampleRate = device->getCurrentSampleRate();
        currentBufferSize = device->getCurrentBufferSizeSamples();
        for (const auto rate : device->getAvailableSampleRates())
            sampleRates.push_back(rate);
        for (const auto size : device->getAvailableBufferSizes())
            bufferSizes.push_back(size);
    }

    return object({
        {"schema", "reidom-device-settings/v1"},
        {"audio", object({
            {"device_type", currentType},
            {"output_device", currentOutput},
            {"follow_system_output", followSystem},
            {"error", audioError},
            {"sample_rate", currentSampleRate},
            {"buffer_size", currentBufferSize},
            {"output_devices", array(outputDevices)},
            {"sample_rates", array(sampleRates)},
            {"buffer_sizes", array(bufferSizes)},
        })},
        {"midi_inputs", array(midiInputs)},
    });
}

std::optional<juce::String> updateAudioOutput(
    juce::AudioDeviceManager& manager,
    const juce::String& requestedOutput,
    bool followSystem,
    std::atomic_bool& plannedSwitch,
    double sampleRate,
    int bufferSize) {
    auto* type = manager.getCurrentDeviceTypeObject();
    if (!type)
        return "No audio backend is available.";
    type->scanForDevices();
    const auto names = type->getDeviceNames(false);
    const auto defaultIndex = type->getDefaultDeviceIndex(false);
    auto* current = manager.getCurrentAudioDevice();
    const auto old = manager.getAudioDeviceSetup();
    auto setup = old;
    if (followSystem) {
        if (!juce::isPositiveAndBelow(defaultIndex, names.size()))
            return "No system audio output is available.";
        if (current && current->isPlaying() && type->getIndexOfDevice(current, false) == defaultIndex)
            return std::nullopt;
        setup.outputDeviceName = names[defaultIndex];
        // The new device owns its sample rate and buffer, not the old endpoint.
        setup.sampleRate = 0;
        setup.bufferSize = 0;
    } else {
        if (requestedOutput.isEmpty() || !names.contains(requestedOutput))
            return "The selected audio output is not available.";
        setup.outputDeviceName = requestedOutput;
        setup.sampleRate = sampleRate;
        setup.bufferSize = bufferSize;
    }
    setup.useDefaultOutputChannels = true;

    // If numbered duplicate names have reordered, close first to force a new physical endpoint.
    const bool reopen = current && setup.outputDeviceName == old.outputDeviceName &&
        (!current->isPlaying() || (followSystem && type->getIndexOfDevice(current, false) != defaultIndex));
    const bool canRestore = current && names.contains(old.outputDeviceName);
    struct SwitchScope {
        std::atomic_bool& planned;
        explicit SwitchScope(std::atomic_bool& value) : planned(value) { planned.store(true); }
        ~SwitchScope() { planned.store(false); }
    } scope(plannedSwitch);
    if (reopen) manager.closeAudioDevice();
    const auto failure = manager.setAudioDeviceSetup(setup, false);
    if (failure.isEmpty())
        return std::nullopt;
    // Opening a new endpoint can discard the old device. Recover when it is still present.
    if (canRestore) {
        const auto rollback = manager.setAudioDeviceSetup(old, false);
        if (rollback.isNotEmpty())
            return failure + " / " + rollback;
    }
    return failure;
}

void configureMidiInputs(juce::AudioDeviceManager& manager, const std::vector<juce::String>& enabledMidiInputIds) {
    for (const auto& device : juce::MidiInput::getAvailableDevices()) {
        const auto enabled = std::ranges::find(enabledMidiInputIds, device.identifier) !=
            enabledMidiInputIds.end();
        manager.setMidiInputDeviceEnabled(device.identifier, enabled);
    }
}

}  // namespace reidom::audio
