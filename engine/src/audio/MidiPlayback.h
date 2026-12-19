#pragma once
#include "SampleFrame.h"

#include <array>
#include <vector>

namespace juce { class var; }
namespace reidom::engine {
struct RenderTrack;
struct RenderNote;
class TimelineMap;
enum class BuiltinVoice;
}  // namespace reidom::engine

namespace reidom::audio {

struct MidiPoint {
    double beat, value, integral = 0.0;
};

struct MidiPlaybackChannel {
    std::vector<MidiPoint> modulation, pressure;
    std::vector<MidiPoint> expression,volume,dynamics;
    std::vector<MidiPoint> pitch;
    std::vector<MidiPoint> pedal;
    std::vector<double> pedalUp;
};

using MidiPlayback = std::array<MidiPlaybackChannel, 16>;
using Oscillator = double (*)(engine::BuiltinVoice, int, double, double, double);

Frame noteSample(const engine::RenderTrack&, const engine::RenderNote&, double beat,
                  double seconds, Oscillator) noexcept;
void prepareMidiNotes(engine::RenderTrack&, const engine::TimelineMap&);
void readMidiPlayback(engine::RenderTrack&, const juce::var& events);

}  // namespace reidom::audio
