#pragma once
#include <array>
#include <cstdint>
#include <algorithm>
#include <limits>
#include <vector>

namespace reidom::audio::vst3 {
inline constexpr int midiKeys = 16 * 128;
// Sample-accurate CC, channel pressure, bend and articulation. Each lane is
// immutable, so restoring a seek requires no scan from the start of the song.
enum ControlLane : uint16_t { mod, volume, expression, pedal, pressure, bend, keyswitch, laneCount };
struct Change { double beat; int value; };
struct Automation {
    std::array<std::vector<Change>,16*laneCount> lanes;
    std::vector<int> active;
    void add(int channel,ControlLane lane,double beat,int value) {
        const auto index=channel*laneCount+lane;
        if(lanes[index].empty()) active.push_back(index);
        lanes[index].push_back({beat,value});
    }
    void prepare() {
        for(auto i:active) std::stable_sort(lanes[i].begin(),lanes[i].end(),
            [](auto a,auto b){return a.beat<b.beat;});
    }
    static int initial(int lane) noexcept {
        if(lane==volume || lane==expression) return 127;
        if(lane==bend) return 8192;
        return lane==keyswitch ? -1 : 0;
    }
};
struct ControlEvent { uint16_t frame,index,value; };
struct NoteEvent {
    uint16_t frame = 0, key = 0;
    uint8_t velocity = 0;
};
struct MidiBlock {
    // Bounded note events. Recovery only needs the keys held at the block boundary.
    std::array<NoteEvent, 1024> events{};
    std::array<uint8_t, midiKeys> held{};
    std::array<ControlEvent,512> controls{};
    std::array<int16_t,16*laneCount> current{};
    uint32_t controlCount=0;
    uint32_t count = 0;
    uint32_t reset = 0;
};

class NoteGate {
public:
    NoteGate() {control_.fill(-1);}
    void automate(const Automation& data,double beat) noexcept {
        const bool seek=beat<lastBeat_ || beat>lastBeat_+.01 || source_!=&data;
        source_=&data;
        lastBeat_=beat;
        if(!seek && beat<nextBeat_) return;
        nextBeat_=std::numeric_limits<double>::infinity();
        for(auto i:data.active) {
            const auto& lane=data.lanes[i];
            const auto next=std::upper_bound(lane.begin(),lane.end(),beat,
                [](double b,const Change& c){return b<c.beat;});
            if(next!=lane.end()) nextBeat_=std::min(nextBeat_,next->beat);
            const int v=next==lane.begin() ? Automation::initial(i%laneCount) : (next-1)->value;
            if(v!=control_[i] || seek) {
                control_[i]=static_cast<int16_t>(v);
                dirty_[i]=v>=0;
                changed_=true;
            }
        }
    }
    void add(int channel, int pitch, int velocity, uint64_t voice) noexcept {
        if (channel < 1 || channel > 16 || pitch < 0 || pitch > 127 || velocity < 1 || velocity > 127) return;
        const auto k = static_cast<uint16_t>((channel - 1) * 128 + pitch);
        if (!desired_[k]) next_[nextCount_++] = k;
        desired_[k] = voice;
        velocity_[k] = static_cast<uint8_t>(velocity);
    }

    void sample(MidiBlock& midi, int frame) noexcept {
        if(frame==0) {
            midi.current=control_;
            midi.controlCount=0;
        }
        if(changed_) {
            for(uint16_t i=0;i<dirty_.size();++i) if(dirty_[i]) {
                if(midi.controlCount<midi.controls.size())
                    midi.controls[midi.controlCount++]={static_cast<uint16_t>(frame),i,static_cast<uint16_t>(control_[i])};
                else midi.reset=1;
                dirty_[i]=false;
            }
            changed_=false;
        }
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
        control_.fill(-1); dirty_.fill(false); source_=nullptr; changed_=false;
        for (int i = 0; i < heldCount_; ++i) held_[heldKeys_[i]] = 0;
        for (int i = 0; i < nextCount_; ++i) desired_[next_[i]] = 0;
        heldCount_ = nextCount_ = 0;
    }
private:
    const Automation* source_=nullptr;
    double lastBeat_=-1,nextBeat_=0;
    std::array<int16_t,16*laneCount> control_{};
    std::array<bool,16*laneCount> dirty_{};
    bool changed_=false;
    std::array<uint64_t,midiKeys> held_{},desired_{};
    std::array<uint16_t,midiKeys> heldKeys_{},next_{};
    std::array<uint8_t,midiKeys> heldVelocity_{},velocity_{};
    int heldCount_ = 0, nextCount_ = 0;
};
} // namespace reidom::audio::vst3
