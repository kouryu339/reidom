#pragma once
#include <juce_audio_formats/juce_audio_formats.h>
#include <map>

namespace reidom::audio::samples {
constexpr size_t limit = 128u << 20;
constexpr auto extensions = "sf2;sf3;sfz;dspreset;dslibrary;multisample;dls;gig;exs;wav;flac;aif;aiff";
constexpr auto audioExtensions = "wav;flac;aif;aiff";
using Block = juce::MemoryBlock;
using String = juce::String;

struct Zone {
    String path;
    int low=0, high=127, root=60, soft=1, loud=127;
    int tune=0, scale=100, loopStart=0, loopEnd=0;
    double db=0, attack=0;
    int program=0;
    String label;
};
using Zones = std::vector<Zone>;
Zones readSfz(const String& text);
Zones readMapping(const String& text, bool bitwig);
Zones readExs(const Block&);
Zones readDls(const Block&, std::map<String,Block>& waves);
std::unique_ptr<juce::AudioFormatReader> openAudio(const void*, size_t, bool vorbis=false);
Block convert(const juce::File&, const Block&);
Block expandSf3(const Block&);
} // namespace reidom::audio::samples
