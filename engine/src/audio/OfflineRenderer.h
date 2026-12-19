#pragma once
#include "../core/EngineTypes.h"
#include <atomic>
#include <memory>
#include <mutex>
#include <thread>

namespace reidom::audio {
struct RenderJob {
    juce::String id, path, projectId, failure;
    int64_t revision = 0;
    bool stems = false;
    int fileCount = 1;
    double peak=0, truePeak=0, rms=0, lufs=-160;
    std::atomic<double> progress{0.0};
    std::atomic_bool cancel{false}, complete{false}, success{false};
    std::mutex commitMutex;
};
struct RenderStem {
    std::size_t trackIndex = 0;
    juce::String fileName;
};
struct RenderOptions {
    double sampleRate = 44100, startBeat = 0, endBeat = 0, tailSeconds = 2;
    int bitDepth = 24;
    std::vector<RenderStem> stems;
};
void renderToFile(std::stop_token stop, std::shared_ptr<RenderJob> job,
                  std::shared_ptr<const engine::AudioSnapshot> snapshot, RenderOptions options,
                  Oscillator oscillator);
} // namespace reidom::audio
