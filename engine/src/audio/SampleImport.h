#pragma once
#include <juce_audio_formats/juce_audio_formats.h>
#include <map>

namespace reidom::audio::samples {
constexpr size_t limit = 128u << 20;
// RIFF size is 32-bit; keep offsets and frame counts representable on 64-bit hosts.
constexpr size_t mappedLimit = sizeof(size_t)>=8 ? 3u<<30 : limit;
void writeSfzBank(const juce::File&, const juce::MemoryBlock&, juce::FileOutputStream&);
constexpr auto extensions = "sf2;sf3;sfz;dspreset;dslibrary;multisample;dls;gig;exs;wav;flac;aif;aiff";
constexpr auto audioExtensions = "wav;flac;aif;aiff";
using Block = juce::MemoryBlock;
using String = juce::String;
enum class Trigger : unsigned { attack, first, legato, release };
constexpr double maxReleaseSeconds = 100;

struct Zone {
    String path;
    int low=0, high=127, root=60, soft=1, loud=127;
    int tune=0, scale=100, loopStart=0, loopEnd=0;
    double db=0, attack=0;
    int program=0;
    String label;
    Trigger trigger=Trigger::attack;
    double release=-1; // negative: keep the legacy short fade
    bool sustainLoop=false;
    bool oneShot=false;
    int group=0,offBy=0;
    int sequence=1, position=1, keySwitch=-1;
    int inLow=0,inHigh=0,outLow=127,outHigh=127;
    double loopFade=0, decay=0, sustain=100, hold=0;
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
