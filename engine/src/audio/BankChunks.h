#pragma once
#include <bit>
#include <cstring>
#include <span>
#include <cstdint>

namespace reidom::audio::riff {
using Bytes = std::span<const unsigned char>;
using Size = std::size_t;
inline unsigned u16(Bytes b, Size at) { return b[at] | (unsigned(b[at+1]) << 8); }
inline unsigned u32(Bytes b, Size at) { return u16(b,at) | (u16(b,at+2) << 16); }
inline int s16(Bytes b, Size at) { return std::bit_cast<int16_t>(static_cast<uint16_t>(u16(b,at))); }
inline bool is(Bytes b, const char* id) { return b.size()>=4 && std::memcmp(b.data(),id,4)==0; }

inline Bytes chunk(Bytes parent, const char* id, const char* list = nullptr) {
    Bytes result;
    while (!parent.empty()) {
        if (parent.size()<8) return {};
        const Size size=u32(parent,4), padded=size+(size&1);
        if (padded>parent.size()-8) return {};
        const auto data=parent.subspan(8,size);
        if (is(parent,id) && (!list || is(data,list))) {
            if (!result.empty()) return {};
            result=list ? data.subspan(4) : data;
        }
        parent=parent.subspan(8+padded);
    }
    return result;
}
}
