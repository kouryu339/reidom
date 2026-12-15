#pragma once
#include <array>
#include <cstdint>

namespace reidom::audio::vst3 {
inline constexpr int midiKeys = 16 * 128;
struct NoteEvent {
    uint16_t frame = 0, key = 0;
    uint8_t velocity = 0;
};
struct MidiBlock {
    // Bounded note events. Recovery only needs the keys held at the block boundary.
    std::array<NoteEvent, 1024> events{};
    std::array<uint8_t, midiKeys> held{};
    uint32_t count = 0;
    uint32_t reset = 0;
};

class NoteGate {
public:
    void add(int channel, int pitch, int velocity, uint64_t voice) noexcept {
        if (channel < 1 || channel > 16 || pitch < 0 || pitch > 127 || velocity < 1 || velocity > 127) return;
        const auto k = static_cast<uint16_t>((channel - 1) * 128 + pitch);
        if (!desired_[k]) next_[nextCount_++] = k;
        desired_[k] = voice;
        velocity_[k] = static_cast<uint8_t>(velocity);
    }

    void sample(MidiBlock& midi, int frame) noexcept {
        if (frame == 0) for (int i = 0; i < heldCount_; ++i) {
            const auto k = heldKeys_[i];
            midi.held[k] = heldVelocity_[k];
        }
        auto emit = [&](uint16_t k, uint8_t velocity) {
            if (midi.count == midi.events.size()) { midi.reset = 1; return; }
            midi.events[midi.count++] = {static_cast<uint16_t>(frame), k, velocity};
        };
        for (int i = 0; i < heldCount_; ++i) {
            const auto k = heldKeys_[i];
            if (held_[k] == desired_[k]) continue;
            emit(k, 0);
            held_[k] = 0;
        }
        for (int i = 0; i < nextCount_; ++i) {
            const auto k = next_[i];
            if (!held_[k]) {
                held_[k] = desired_[k];
                heldVelocity_[k] = velocity_[k];
                emit(k, velocity_[k]);
            }
            desired_[k] = 0;
            heldKeys_[i] = k;
        }
        heldCount_ = nextCount_;
        nextCount_ = 0;
    }

    void retrigger() noexcept {
        for (int i = 0; i < heldCount_; ++i) held_[heldKeys_[i]] = UINT64_MAX;
    }

    void reset() noexcept {
        for (int i = 0; i < heldCount_; ++i) held_[heldKeys_[i]] = 0;
        for (int i = 0; i < nextCount_; ++i) desired_[next_[i]] = 0;
        heldCount_ = nextCount_ = 0;
    }
private:
    std::array<uint64_t,midiKeys> held_{},desired_{};
    std::array<uint16_t,midiKeys> heldKeys_{},next_{};
    std::array<uint8_t,midiKeys> heldVelocity_{},velocity_{};
    int heldCount_ = 0, nextCount_ = 0;
};
} // namespace reidom::audio::vst3
