#include "SamplerSound.h"
#include "SampleImport.h"
#include "../protocol/JsonUtils.h"
#include <juce_audio_formats/juce_audio_formats.h>
#include <algorithm>
#include <cmath>

namespace reidom::audio {
int drumPadIndex(int pitch) noexcept {
    switch (pitch) { case 36: return 0; case 38: return 1; case 42: return 2; case 46: return 3; default: return -1; }
}

const SamplerSound& voiceSample(const SamplerSound& sampler, const DrumSamples& drums, int pitch) noexcept {
    if (sampler.source) return sampler;
    const auto pad = drumPadIndex(pitch);
    return pad>=0 ? drums[static_cast<std::size_t>(pad)] : sampler;
}

std::optional<juce::String> readDrumSamples(const juce::var& value, DrumSamples& destination) {
    const auto* entries = value.getArray();
    if (!entries || entries->size()>static_cast<int>(kDrumPadPitches.size())) return "Invalid drum kit samples";
    DrumSamples samples;
    for (const auto& entry : *entries) {
        const auto pitch = engine::property(entry,"root_pitch");
        if (!(pitch.isInt() || pitch.isInt64() || pitch.isDouble()) || !std::isfinite(static_cast<double>(pitch)) ||
            static_cast<double>(pitch)<0 || static_cast<double>(pitch)>127 ||
            std::floor(static_cast<double>(pitch))!=static_cast<double>(pitch)) return "Invalid drum pad pitch";
        const auto index = drumPadIndex(static_cast<int>(pitch));
        if (index<0 || samples[static_cast<std::size_t>(index)].source) return "Invalid or duplicate drum pad";
        if (auto failure = readSamplerSound(entry,samples[static_cast<std::size_t>(index)])) return failure;
    }
    destination=std::move(samples);
    return std::nullopt;
}

juce::var drumSamplesVar(const DrumSamples& samples, bool includeWav) {
    juce::Array<juce::var> list;
    for (const auto& pad : samples)
        if (pad.source) list.add(samplerSoundVar(pad,includeWav));
    return juce::var(list);
}

std::optional<juce::String> readSamplerSound(const juce::var& value, SamplerSound& dest) {
    if (!value.isObject()) return "Choose a WAV, AIFF or FLAC sample";
    auto next = dest;
    const auto root = engine::property(value, "root_pitch");
    if (!root.isInt() && !root.isInt64() && !root.isDouble())
        return "Sample root note must be an integer from 0 to 127";
    const auto pitch = static_cast<double>(root);
    if (!std::isfinite(pitch) || pitch < 0 || pitch > 127 || pitch != std::floor(pitch))
        return "Sample root note must be an integer from 0 to 127";
    next.rootPitch = static_cast<int>(pitch);
    const auto data = engine::property(value, "wav_base64");
    if (!data.isVoid()) {
        const auto encoded = data.isString() ? data.toString() : juce::String{};
        constexpr auto maxEncoded = static_cast<int>((kMaxSampleFileBytes + 2) / 3 * 4);
        if (encoded.isEmpty() || encoded.length() > maxEncoded)
            return "Choose a WAV, AIFF or FLAC sample no larger than 512 KiB";
        juce::MemoryBlock bytes;
        juce::MemoryOutputStream decoder(bytes, false);
        if (!juce::Base64::convertFromBase64(decoder, encoded))
            return "Invalid sample data";
        decoder.flush();
        if (bytes.getSize() > kMaxSampleFileBytes)
            return "Choose a WAV, AIFF or FLAC sample no larger than 512 KiB";
        auto reader=samples::openAudio(bytes.getData(),bytes.getSize());
        if (!reader || reader->numChannels < 1 || reader->numChannels > 2 ||
            !std::isfinite(reader->sampleRate) || reader->sampleRate < 8000 || reader->sampleRate > 192000 ||
            reader->lengthInSamples < 2 || reader->lengthInSamples > reader->sampleRate * 8.0)
            return "Audio samples must be mono or stereo, 8–192 kHz and no longer than 8 seconds";
        const auto length = static_cast<int>(reader->lengthInSamples);
        juce::AudioBuffer<float> samples(static_cast<int>(reader->numChannels), length);
        if (!reader->read(&samples, 0, length, 0, true, reader->numChannels == 2))
            return "Could not read the sample";
        auto source = std::make_shared<SampleData>();
        source->name = juce::File::createLegalFileName(engine::stringProperty(value, "name", "Sample")).trim().substring(0, 80);
        if (source->name.isEmpty()) source->name = "Sample";
        source->encodedWav = encoded;
        source->rate = reader->sampleRate;
        source->fileBytes = bytes.getSize();
        source->frames.resize(static_cast<std::size_t>(length));
        if(reader->numChannels==2) source->right.resize(source->frames.size());
        const auto* left = samples.getReadPointer(0);
        const auto* right = reader->numChannels == 2 ? samples.getReadPointer(1) : left;
        for (int i = 0; i < length; ++i) {
            if(!std::isfinite(left[i]) || !std::isfinite(right[i])) return "Audio samples contain invalid audio values";
            source->frames[i]=std::clamp(left[i],-1.f,1.f);
            if(!source->right.empty()) source->right[i]=std::clamp(right[i],-1.f,1.f);
        }
        next.source = std::move(source);
    }
    if (!next.source) return "Choose a WAV, AIFF or FLAC sample first";
    dest = std::move(next);
    return std::nullopt;
}

juce::var samplerSoundVar(const SamplerSound& sound, bool includeWav) {
    if (!sound.source) return {};
    const auto& data = *sound.source;
    auto value = engine::object({{"name", data.name}, {"root_pitch", sound.rootPitch},
        {"duration_seconds", static_cast<double>(data.frames.size()) / data.rate}});
    if (includeWav) value.getDynamicObject()->setProperty("wav_base64", data.encodedWav);
    return value;
}

Frame sampleVoice(const SamplerSound& sound, int pitch, double elapsed, double duration,
                   double phaseTime) noexcept {
    if (!sound.source || elapsed < 0.0 || elapsed >= duration || phaseTime < 0.0) return 0;
    const auto& data = *sound.source;
    const auto position = phaseTime * std::exp2((pitch - sound.rootPitch) / 12.0) * data.rate;
    const auto end = static_cast<double>(data.frames.size() - 1);
    if (!std::isfinite(position) || position >= end) return 0;
    const auto gain = std::min({1.0, elapsed / 0.003, (duration - elapsed) / 0.012,
        (end - position) / (data.rate * 0.003)});
    const auto left=interpolate(data.frames,position,0,data.frames.size());
    return Frame{left,data.right.empty()?left:interpolate(data.right,position,0,data.right.size())}*gain;
}
} // namespace reidom::audio
