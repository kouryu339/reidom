#pragma once
#include <cstddef>
#include <cstdint>
#include <span>

namespace reidom::audio {
struct SoundFont;

// A hint, not a voice cache: never influences which samples are played.
// Only the background worker may touch pages here.
struct PageBudget {
    static constexpr size_t maxPages=1024;
    size_t touched=0;
    bool full() const noexcept { return touched>=maxPages; }
    void warm(std::span<const unsigned char> bytes) noexcept;
};
void warmLayers(PageBudget&,const SoundFont&,int pitch,int velocity,uint32_t mask,
                double age,double until,double duration) noexcept;
}
