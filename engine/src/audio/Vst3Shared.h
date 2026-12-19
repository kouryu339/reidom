#pragma once

#include <array>
#include <atomic>
#include <cstdint>
#include "Vst3Midi.h"

namespace reidom::audio::vst3 {
inline constexpr int block = 256;
inline constexpr int pipeline = 2 * block;
inline constexpr int maxLatency = 4096;
inline constexpr int maxStateBytes = 256 * 1024;
inline constexpr uint32_t magic = 0x52494433;
enum Stage : uint32_t { free = 0, waiting, processing, done };
enum Control : uint32_t { none = 0, showEditor, saveState, closeEditor };
using AudioBlock = std::array<std::array<float, block>, 2>;

// The words are naturally aligned in a shared file. These atomics must compile
// to address-free instructions: the views have different virtual addresses.
inline auto shared(uint32_t& word) noexcept { return std::atomic_ref<uint32_t>(word); }
static_assert(std::atomic_ref<uint32_t>::is_always_lock_free);
struct Packet {
    alignas(64) uint32_t stage = free;
    uint32_t sequence = 0;
    double beat = 0, bpm = 120, seconds = 0;
    uint32_t playing = 1;
    AudioBlock audio{};
    MidiBlock midi{};
};
struct Channel {
    uint32_t signature = magic;
    uint32_t online = 0, stop = 0, request = 0, outcome = 0, hasEditor = 0;
    uint32_t latency = 0, parent = 0, heartbeat = 0;
    double sampleRate = 44100;
    std::array<Packet, 4> packets{};
};
struct Delay {
    std::array<std::array<float,2*(maxLatency+pipeline)>,2> audio{};
    int cursor=0, fill=0, length=0;
    void reset() noexcept { cursor=fill=0; }
    void tick(float& left,float& right,int samples) noexcept {
        if (samples!=length) { reset(); length=samples; }
        if (!samples) return;
        const auto oldL=audio[0][cursor], oldR=audio[1][cursor];
        audio[0][cursor]=left; audio[1][cursor]=right;
        left=fill>=samples ? oldL : 0.0f; right=fill>=samples ? oldR : 0.0f;
        if (++cursor==samples) cursor=0;
        if (fill<samples) ++fill;
    }
};
} // namespace reidom::audio::vst3
