#pragma once
#include <algorithm>
#include <cmath>
#include <cstddef>

namespace reidom::audio {
struct Frame {
    double left,right;
    constexpr Frame(double mono=0) : left(mono),right(mono) {}
    constexpr Frame(double l,double r) : left(l),right(r) {}
    Frame operator*(double gain) const noexcept {return {left*gain,right*gain};}
    void add(float& l,float& r,double gain) const noexcept {
        l+=static_cast<float>(left*gain);
        r+=static_cast<float>(right*gain);
    }
};

// Four-point Hermite. Clamp non-looping boundaries, wrap taps at a loop seam.
template<class Buffer>
double interpolate(const Buffer& data,double position,size_t start,size_t end,
                   size_t loop=0,bool looping=false) noexcept {
    const auto i=static_cast<size_t>(position);
    const auto x=position-double(i);
    const double b=data[i];
    if(x==0) return b;
    const auto next=[&](size_t j){return j+1<end ? j+1 : (looping ? loop : j);};
    const auto j=next(i);
    const double a=data[i>start?i-1:i],c=data[j],d=data[next(j)];
    return b+.5*x*((c-a)+x*(2*a-5*b+4*c-d+x*(3*(b-c)+d-a)));
}
struct LayerState {
    unsigned sequence=0;
    double dynamics=0;
    int articulation=-1;
    int chokeGroup=0;
    double chokeAt=-1;
    static constexpr double chokeFade=.005;
    void chokeBy(const LayerState& next,double elapsed) noexcept {
        if(chokeGroup && chokeGroup==next.chokeGroup && elapsed>0 &&
           (chokeAt<0 || elapsed+chokeFade<chokeAt)) chokeAt=elapsed+chokeFade;
    }
};
} // namespace reidom::audio
