#pragma once
#include <juce_core/juce_core.h>
#include "BankChunks.h"

namespace reidom::audio {
bool isLocalSource(const juce::String& id);
juce::File soundDirectory();
juce::var listLocalSounds();
juce::var importLocalSource(const juce::String& path); // throws juce::String on invalid input
juce::var inspectSoundBank(riff::Bytes bytes);
struct BankView {
    std::unique_ptr<juce::MemoryMappedFile> mapping;
    riff::Bytes bytes;
    juce::String id;
};
BankView openBank(const juce::File&,size_t length);
}
