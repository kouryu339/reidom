#pragma once
#include <array>
#include <algorithm>
#include <cmath>
#include <numbers>
#include <vector>

namespace reidom::audio {
// Offline stereo BS.1770 K weighting, 400 ms windows with 75% overlap.
// Store ten block energies per second, never the whole output stream.
class Loudness {
    struct Filter {
        double b0,b1,b2,a1,a2,z1=0,z2=0;
        double tick(double x) {
            const double y=b0*x+z1;
            z1=b1*x-a1*y+z2;
            z2=b2*x-a2*y;
            return y;
        }
    };
    std::array<Filter,2> shelf{},highpass{};
    std::array<double,4> sums{};
    std::vector<double> blocks;
    double recent=0;
    // Include the current partial 100 ms bucket and four previous buckets.
    // Reading the meter never consumes peaks from another observer.
    std::array<double,5> peaks{};
    int step,position=0;
    size_t slot=0;
public:
    explicit Loudness(double rate) : step(static_cast<int>(std::round(rate*.1))) {
        const auto stage=[rate](double hz,double q,bool high) {
            const auto t=std::tan(std::numbers::pi*hz/rate);
            const auto c=t/q, k=t*t, a=1+c+k;
            const auto h=std::pow(10.,3.999843853973347/20.);
            const auto mid=std::pow(h,.4996667741545416);
            return Filter{high?1.:(h+mid*c+k)/a,high?-2.:2*(k-h)/a,high?1.:(h-mid*c+k)/a,
                          2*(k-1)/a,(1-c+k)/a};
        };
        shelf.fill(stage(1681.974450955533,.7071752369554196,false));
        highpass.fill(stage(38.13547087602444,.5003270373238773,true));
    }
    double heldPeak() const noexcept {return *std::max_element(peaks.begin(),peaks.end());}
    void push(double l,double r,bool collect=true,double peak=0) {
        peaks[slot%5]=std::max(peaks[slot%5],peak);
        l=highpass[0].tick(shelf[0].tick(l));
        r=highpass[1].tick(shelf[1].tick(r));
        sums[slot%4]+=l*l+r*r;
        if(++position==step) {
            position=0;
            if(++slot>=4) {
                recent=(sums[0]+sums[1]+sums[2]+sums[3])/(4*step);
                if(collect) blocks.push_back(recent);
            }
            sums[slot%4]=0;
            peaks[slot%5]=0;
        }
    }
    double momentary() const {return recent>0 ? 10.*std::log10(recent)-.691 : -160.;}
    double integrated() const {
        const auto mean=[&](double gate) {
            double total=0;
            size_t n=0;
            for(double e:blocks) if(e>=gate) {total+=e;++n;}
            return n?total/n:0.;
        };
        const auto floor=std::pow(10.,(-70.+.691)/10.);
        const auto level=mean(std::max(floor,.1*mean(floor)));
        return level>0 ? 10.*std::log10(level)-.691 : -160.;
    }
};
} // namespace reidom::audio
