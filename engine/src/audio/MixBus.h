#pragma once
#include <juce_audio_basics/juce_audio_basics.h>
#include <array>
#include <cmath>
#include <algorithm>
#include "TrackEffects.h"
#include "TruePeak.h"

namespace reidom::audio {
struct BusSettings {
    std::array<double,4> groups{1,1,1,1};
    std::array<TrackEffectSettings,4> effects{};
    double roomSize=.64,roomReturn=1.;
    bool limiter=false;
};
struct Routing {
    int group=0;
    double send=0;
    double gain(const BusSettings& settings) const noexcept {
        return group==0 ? 1. : settings.groups[group-1];
    }
};

// One accumulator per output frame; sends tap the track after inserts,
// before group processing and follow the group fader.
struct MixFrame {
    std::array<std::array<float,2>,5> sums{};
    float sendL=0,sendR=0;
    void add(float l,float r,const Routing& route,const BusSettings& bus) noexcept {
        auto& pair=sums[route.group];
        pair[0]+=l; pair[1]+=r;
        const auto wet=static_cast<float>(route.send*route.gain(bus));
        sendL+=l*wet; sendR+=r*wet;
    }
};

// Stereo-linked peak detector, 128-frame lookahead, fixed storage. Hold a
// peak for the full delay so short impulses cannot escape during release.
class MixBus {
public:
    static constexpr int latency=128;
    void prepare(double rate) {
        room.setSampleRate(rate);
        for(auto& rack:racks) rack.prepare(rate);
        roomSize=-1.;
        configure({});
        recovery=1.-std::exp(-1./(.09*rate));
        reset();
    }
    void configure(const BusSettings& settings) {
        for(size_t i=0;i<racks.size();++i) {
            const auto& fx=settings.effects[i];
            const bool enabled=fx.eqEnabled||fx.compressorEnabled||fx.delayEnabled||fx.reverbEnabled;
            if(!enabled && enabledRack[i]) racks[i].reset();
            enabledRack[i]=enabled;
            racks[i].configure(fx);
        }
        if(roomSize==settings.roomSize) return;
        roomSize=settings.roomSize;
        juce::Reverb::Parameters p;
        p.roomSize=static_cast<float>(roomSize); p.dryLevel=0; p.wetLevel=.25f;
        room.setParameters(p);
    }
    void reset() noexcept {
        room.reset();
        for(auto& rack:racks) rack.reset();
        detector.reset();
        delay={}; index=head=tail=0; tick=0; gain=1.; active=false;
        smooth.fill(1.); gainSum=static_cast<double>(smooth.size());
    }
    void sum(MixFrame& frame,const BusSettings& settings,double& l,double& r) noexcept {
        l+=frame.sums[0][0]; r+=frame.sums[0][1];
        for(size_t i=0;i<racks.size();++i) {
            auto& [a,b]=frame.sums[i+1];
            if(enabledRack[i]) racks[i].processSample(a,b);
            l+=a*settings.groups[i]; r+=b*settings.groups[i];
        }
        auto sendL=frame.sendL, sendR=frame.sendR;
        if(sendL!=0 || sendR!=0) active=true;
        if(!active) return;
        room.processStereo(&sendL,&sendR,1);
        l+=sendL*settings.roomReturn; r+=sendR*settings.roomReturn;
    }
    void process(double& l,double& r,bool enabled) noexcept {
        if(!enabled) {l=std::tanh(l); r=std::tanh(r); return;}
        const auto pair=delay[index];
        delay[index]={l,r};
        index=(index+1)%latency;
        constexpr double ceiling=.891250938; // -1 dBTP target
        const double peak=detector.push(l,r);
        // Sliding maximum over the entire lookahead. Keep smaller, later
        // peaks queued even when an earlier transient has reduced gain.
        constexpr int capacity=latency+2;
        while(head!=tail && peaks[head].until<tick) head=(head+1)%capacity;
        while(head!=tail && peaks[(tail+capacity-1)%capacity].value<=peak)
            tail=(tail+capacity-1)%capacity;
        peaks[tail]={peak,tick+latency};
        tail=(tail+1)%capacity;
        const auto target=ceiling/std::max(ceiling,peaks[head].value);
        gain=std::min(target,gain+recovery*(target-gain));
        auto& old=smooth[tick++%smooth.size()];
        gainSum+=gain-old;
        old=gain;
        const auto applied=gainSum/smooth.size();
        l=pair[0]*applied; r=pair[1]*applied;
    }
private:
    TruePeak detector;
    std::array<TrackEffectProcessor,4> racks;
    std::array<bool,4> enabledRack{};
    double roomSize=-1;
    juce::Reverb room;
    bool active=false;
    struct Peak { double value; uint64_t until; };
    std::array<Peak,latency+2> peaks{};
    std::array<double,64> smooth{};
    double gainSum=64;
    uint64_t tick=0;
    int index=0,head=0,tail=0;
    double gain=1.,recovery=0.;
    std::array<std::array<double,2>,latency> delay{};
};
} // namespace reidom::audio
