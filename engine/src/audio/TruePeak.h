#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <numbers>

namespace reidom::audio {
// Four samples per interval: the original and three windowed-sinc phases.
// Detector only: no SRC latency in the dry signal. Flush taps zeros at EOF.
class TruePeak {
public:
    static constexpr int taps=24;
    TruePeak() {
        constexpr double pi=std::numbers::pi;
        for(int phase=1;phase<4;++phase) {
            auto& row=weights[phase-1];
            double total=0;
            for(int i=0;i<taps;++i) {
                const double x=i-(taps/2-1)-phase*.25;
                const double angle=2*pi*x/taps;
                const double window=.42+.5*std::cos(angle)+.08*std::cos(2*angle);
                total+=row[i]=window*std::sin(pi*x)/(pi*x);
            }
            for(auto& v:row) v/=total;
        }
    }
    void reset() noexcept { history={}; offset=0; }
    double push(double l,double r) noexcept {
        history[offset]=history[offset+taps]={l,r};
        offset=(offset+1)%taps;
        double peak=std::max(std::abs(l),std::abs(r));
        for(const auto& row:weights) {
            double a=0,b=0;
            for(int i=0;i<taps;++i) {
                a+=history[offset+i][0]*row[i];
                b+=history[offset+i][1]*row[i];
            }
            peak=std::max({peak,std::abs(a),std::abs(b)});
        }
        return peak;
    }
private:
    std::array<std::array<double,taps>,3> weights{};
    std::array<std::array<double,2>,2*taps> history{};
    int offset=0;
};
} // namespace reidom::audio
