#pragma once

#include "Vst3Shared.h"
#include "Vst3Process.h"
#include <juce_core/juce_core.h>
#include <memory>
#include <optional>
#include <stop_token>

namespace reidom::audio {

struct Vst3Slot {
    juce::String id, plugin, label, state;
    bool bypass = false;
    bool operator==(const Vst3Slot&) const = default;
};
std::optional<juce::String> readVst3Slot(const juce::var&, Vst3Slot&);
juce::var vst3SlotVar(const Vst3Slot&, bool includeState);
juce::File vst3Grant(const juce::String& nonce);

class Vst3Live final {
public:
    static std::shared_ptr<Vst3Live> start(const juce::var& grant, const Vst3Slot&, double rate,
                                          juce::String& error);
    static bool verifyFixture(const juce::String& path,const juce::String& id, bool instrument=false);
    ~Vst3Live();
    int latency() const noexcept { return vst3::pipeline + pluginLatency_; }
    bool isRunning() const;
    int processingLatency() const noexcept { return pluginLatency_; }
    bool rateMatches(double rate) const noexcept { return std::abs(rate-rate_)<.01; }
    bool hasEditor() const noexcept;
    void retire() noexcept;
    uint32_t misses() const noexcept { return missed_.load(std::memory_order_relaxed); }
    bool control(vst3::Control, juce::String& dataOrError);
    const juce::var& grant() const noexcept { return grant_; }
    void tick(float& left, float& right, double beat, double bpm, bool enabled=true,
              double seconds=0, bool playing=true) noexcept;
    void flush() noexcept;
    void automate(const vst3::Automation& data,double beat) noexcept { gate_.automate(data,beat); }
    void retrigger() noexcept { gate_.retrigger(); }
    void note(int channel, int pitch, int velocity, uint64_t voice) noexcept { gate_.add(channel,pitch,velocity,voice); }
    bool render(vst3::AudioBlock&, double beat, double bpm, double seconds, std::stop_token, juce::String&, const vst3::MidiBlock* midi = nullptr);

private:
    struct Folder { explicit Folder(juce::File p) : path(std::move(p)) {} ~Folder(); juce::File path; };
    Vst3Live(const juce::var&, double, juce::File);
    const juce::var grant_;
    const double rate_;
    Folder folder_;
    juce::MemoryMappedFile mapping_;
    Vst3Process child_;
    vst3::Channel* channel_ = nullptr;
    int pluginLatency_ = 0;
    uint32_t sequence_ = 1, first_ = 1;
    int cursor_ = 0;
    int dryCursor_ = 0, dryFill_ = 0;
    double beat_ = 0, bpm_ = 120, seconds_ = 0;
    bool playing_ = false;
    bool instrument_ = false;
    vst3::NoteGate gate_;
    vst3::MidiBlock midi_;
    vst3::AudioBlock input_{}, output_{};
    std::array<std::array<float,vst3::maxLatency+vst3::pipeline>,2> dry_{};
    bool wet_ = false;
    std::atomic<uint32_t> missed_{0};
};

int runVst3Live(const juce::File& directory);
} // namespace reidom::audio
