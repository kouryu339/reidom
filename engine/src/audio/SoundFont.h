#pragma once
#include "SampleFrame.h"

#include <juce_core/juce_core.h>
#include <memory>
#include <optional>
#include <utility>

namespace reidom::audio {

struct SoundFontBank;
struct SoundFont {
    std::shared_ptr<const SoundFontBank> bank;
    int preset = 0;
    juce::String packId;
    int packPreset = 0;
    bool packMissing = false;
};

inline constexpr std::size_t kSoundFontBytes = 6 * 1024 * 1024;
// Prepared on the control thread. Never load or decode a bank in the audio callback.
SoundFont starterInstrument(const juce::String& id);
juce::Array<juce::var> starterInstrumentIds();
juce::var installedSounds();
std::optional<juce::String> readSoundFont(const juce::var&, SoundFont&, bool allowMissingPack = false);
juce::var soundFontVar(const SoundFont&, bool includeData);
std::size_t soundFontBytes(const SoundFont&) noexcept;
std::size_t mappedBankBytes(const SoundFont&) noexcept;
std::size_t residentBankBytes(const SoundFont&) noexcept;
std::size_t soundFontMemory(const SoundFont&) noexcept;
juce::String soundFontKeyMap(const SoundFont&);
std::pair<int,int> soundFontPreviewNote(const SoundFont&) noexcept;
bool dynamicLayers(const SoundFont&) noexcept;
double soundFontRelease(const SoundFont&, int pitch, int velocity, bool legato, LayerState& state,
                        double duration,uint32_t* mask=nullptr) noexcept;
Frame soundFontVoice(const SoundFont&, int pitch, int velocity, double elapsed,
                      double duration, double phaseTime, bool legato=false, LayerState state={},uint32_t mask=UINT32_MAX) noexcept;

} // namespace reidom::audio
