#pragma once
#include "SampleFrame.h"

#include <juce_core/juce_core.h>
#include <array>
#include <memory>
#include <optional>
#include <vector>

namespace reidom::audio {
inline constexpr std::size_t kMaxSampleFileBytes = 512 * 1024;
inline constexpr std::size_t kMaxProjectSampleBytes = 2 * 1024 * 1024;

struct SampleData {
    juce::String name, encodedWav;
    double rate = 0;
    std::size_t fileBytes = 0;
    std::vector<float> frames, right;
};

struct SamplerSound {
    std::shared_ptr<const SampleData> source;
    int rootPitch = 60;
};

inline constexpr std::array<int,4> kDrumPadPitches{36,38,42,46};
using DrumSamples = std::array<SamplerSound,kDrumPadPitches.size()>;
int drumPadIndex(int pitch) noexcept;
const SamplerSound& voiceSample(const SamplerSound&, const DrumSamples&, int pitch) noexcept;
std::optional<juce::String> readDrumSamples(const juce::var&, DrumSamples&);
juce::var drumSamplesVar(const DrumSamples&, bool includeWav);

std::optional<juce::String> readSamplerSound(const juce::var&, SamplerSound&);
juce::var samplerSoundVar(const SamplerSound&, bool includeWav);
Frame sampleVoice(const SamplerSound&, int pitch, double elapsed, double duration,
                   double phaseTime) noexcept;
} // namespace reidom::audio
