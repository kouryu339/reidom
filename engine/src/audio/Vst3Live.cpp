#include "Vst3Live.h"
#include "../protocol/JsonUtils.h"
#include <algorithm>
#include <cmath>
#include <mutex>
#ifdef _WIN32
 #define NOMINMAX
 #include <windows.h>
#endif

namespace reidom::audio {
using namespace vst3;
using namespace engine;

std::optional<juce::String> readVst3Slot(const juce::var& value,Vst3Slot& slot) {
    if (value.isVoid()) return {};
    if (!value.isObject()) return "Invalid VST3 insert";
    auto id=stringProperty(value,"id"), plugin=stringProperty(value,"class_id"), label=stringProperty(value,"name");
    const auto encoded=property(value,"state_base64");
    if (id.isEmpty() || id.length()>80 || plugin.isEmpty() || plugin.length()>512 || label.isEmpty() || label.length()>100 ||
        (!encoded.isVoid() && (!encoded.isString() || encoded.toString().length()>4*((maxStateBytes+2)/3))))
        return "Invalid VST3 insert metadata or state size";
    if (!encoded.isVoid() && encoded.toString().isNotEmpty()) {
        juce::MemoryOutputStream decoded;
        if (!juce::Base64::convertFromBase64(decoded,encoded.toString()) || decoded.getDataSize()>maxStateBytes)
            return "Invalid VST3 state data";
    }
    slot={id,plugin,label,encoded.toString(),boolProperty(value,"bypass")};
    return {};
}

juce::var vst3SlotVar(const Vst3Slot& slot,bool includeState) {
    if (slot.id.isEmpty()) return {};
    auto v=object({{"id",slot.id},{"class_id",slot.plugin},{"name",slot.label},{"bypass",slot.bypass}});
    if (includeState && slot.state.isNotEmpty()) v.getDynamicObject()->setProperty("state_base64",slot.state);
    return v;
}

juce::File vst3Grant(const juce::String& nonce) {
    if (nonce.length()<12 || nonce.length()>96 || !nonce.containsOnly("0123456789abcdef-")) return {};
    return juce::File::getSpecialLocation(juce::File::tempDirectory).getChildFile("reidom-vst-grant-"+nonce+".json");
}

Vst3Live::Folder::~Folder() {
    for (const auto* file : {"request.json","audio.bin","state.txt","error.txt"})
        (void)path.getChildFile(file).deleteFile();
    (void)path.deleteFile();
}

Vst3Live::Vst3Live(const juce::var& config,double rate,juce::File folder)
    : grant_(config.clone()),rate_(rate),folder_(std::move(folder)),
      mapping_(folder_.path.getChildFile("audio.bin"),juce::MemoryMappedFile::readWrite),
      instrument_(boolProperty(config,"instrument")) {}

std::shared_ptr<Vst3Live> Vst3Live::start(const juce::var& grant,const Vst3Slot& slot,double rate,juce::String& failure) {
    if (!std::isfinite(rate) || rate<8000 || rate>192000) { failure="Unsupported audio sample rate"; return {}; }
    const auto work=juce::File::getSpecialLocation(juce::File::tempDirectory).getChildFile("reidom-live-"+juce::Uuid().toString());
    if (work.exists() || work.createDirectory().failed()) { failure="Cannot create VST3 work directory"; return {}; }
    Channel initial;
    initial.sampleRate=rate;
#ifdef _WIN32
    initial.parent=GetCurrentProcessId();
#endif
    if (!work.getChildFile("audio.bin").replaceWithData(&initial,sizeof(initial))) {
        Folder cleanup(work); failure="Cannot create VST3 audio channel"; return {};
    }
    auto instance=std::shared_ptr<Vst3Live>(new Vst3Live(grant,rate,work));
    instance->channel_=static_cast<Channel*>(instance->mapping_.getData());
    auto config=grant.clone();
    config.getDynamicObject()->setProperty("state_base64",slot.state);
    if (!instance->channel_ || instance->mapping_.getSize()!=sizeof(Channel) ||
        !work.getChildFile("request.json").replaceWithText(juce::JSON::toString(config,true))) {
        failure="Cannot open VST3 audio channel"; return {};
    }
    if (!instance->child_.start(work)) {
        failure="Cannot start isolated VST3 host"; return {};
    }
    const auto until=juce::Time::getMillisecondCounter()+4500;
    do {
        if (shared(instance->channel_->online).load(std::memory_order_acquire)) {
            instance->pluginLatency_=static_cast<int>(instance->channel_->latency);
            if (instance->pluginLatency_>=0 && instance->pluginLatency_<=maxLatency) return instance;
            failure="Unsupported VST3 latency"; return {};
        }
        juce::Thread::sleep(10);
    } while (instance->child_.running() && juce::Time::getMillisecondCounter()<until);
    failure=work.getChildFile("error.txt").loadFileAsString();
    if (failure.isEmpty()) failure="Plugin did not start within the time budget";
    return {};
}

Vst3Live::~Vst3Live() {
    retire();
    if (child_.running() && !child_.wait(100)) {
        (void)child_.kill(); (void)child_.wait(300);
    }
}
void Vst3Live::retire() noexcept {
    if (channel_) shared(channel_->stop).store(1,std::memory_order_release);
}
bool Vst3Live::isRunning() const {
    return channel_ && shared(channel_->online).load(std::memory_order_acquire) &&
        child_.running();
}
bool Vst3Live::hasEditor() const noexcept { return channel_ && channel_->hasEditor!=0; }

bool Vst3Live::control(Control action,juce::String& text) {
    if (!isRunning()) { text="Plugin process is not running"; return false; }
    if (shared(channel_->request).load()!=none) { text="Plugin is busy"; return false; }
    shared(channel_->outcome).store(0);
    shared(channel_->request).store(action,std::memory_order_release);
    for (int i=0;i<100 && isRunning();++i) {
        const auto result=shared(channel_->outcome).load(std::memory_order_acquire);
        if (result!=0) {
            if (result==1) {
                if (action==saveState) text=folder_.path.getChildFile("state.txt").loadFileAsString();
                return true;
            }
            text="Plugin could not handle the editor or state request";
            return false;
        }
        juce::Thread::sleep(10);
    }
    text="Plugin did not answer";
    return false;
}

void Vst3Live::flush() noexcept {
    sequence_+=4; first_=sequence_;
    cursor_=0; dryCursor_=0; dryFill_=0; wet_=false;
    gate_.reset();
}

void Vst3Live::tick(float& left,float& right,double beat,double bpm,bool enabled,double seconds,bool playing) noexcept {
    if (cursor_==0) {
        if (instrument_) { midi_.count=0; midi_.reset=0; midi_.held.fill(0); }
        beat_=beat; bpm_=bpm; seconds_=seconds; playing_=playing;
        wet_=false;
        const auto wanted=sequence_-2;
        for (auto& packet : channel_->packets) {
            if (shared(packet.stage).load(std::memory_order_acquire)!=done) continue;
            if (sequence_-first_>=2 && packet.sequence==wanted && shared(channel_->online).load(std::memory_order_relaxed)) {
                output_=packet.audio; wet_=true;
            }
            if (static_cast<int32_t>(packet.sequence-wanted)<=0 || sequence_-first_<2)
                shared(packet.stage).store(free,std::memory_order_release);
        }
        if (enabled && !wet_ && sequence_-first_>=2) missed_.fetch_add(1,std::memory_order_relaxed);
    }
    if (instrument_) gate_.sample(midi_,cursor_);
    input_[0][cursor_]=left; input_[1][cursor_]=right;
    const auto delayedL=dry_[0][dryCursor_], delayedR=dry_[1][dryCursor_];
    dry_[0][dryCursor_]=left; dry_[1][dryCursor_]=right;
    if (++dryCursor_==latency()) dryCursor_=0;
    if (enabled && wet_) { left=output_[0][cursor_]; right=output_[1][cursor_]; }
    else { left=dryFill_>=latency() ? delayedL : 0; right=dryFill_>=latency() ? delayedR : 0; }
    dryFill_=std::min(dryFill_+1,latency());
    if (++cursor_==block) {
        auto& packet=channel_->packets[sequence_%channel_->packets.size()];
        if (shared(packet.stage).load(std::memory_order_acquire)==free && shared(channel_->online).load(std::memory_order_relaxed)) {
            packet.sequence=sequence_; packet.beat=beat_; packet.bpm=bpm_; packet.audio=input_;
            packet.seconds=seconds_; packet.playing=playing_?1:0;
            if (instrument_) packet.midi=midi_;
            shared(packet.stage).store(waiting,std::memory_order_release);
        }
        ++sequence_; cursor_=0;
    }
}

bool Vst3Live::render(AudioBlock& audio,double beat,double bpm,double seconds,std::stop_token stop,juce::String& error,const MidiBlock* midi) {
    auto& packet=channel_->packets[0]; // Dedicated offline instance, no callback producer.
    if (!isRunning() || shared(packet.stage).load(std::memory_order_acquire)!=free) {
        error="Plugin exited during export"; return false;
    }
    packet.sequence=sequence_++; packet.beat=beat; packet.bpm=bpm; packet.seconds=seconds;
    packet.playing=1; packet.audio=audio;
    if (midi) packet.midi=*midi;
    shared(packet.stage).store(waiting,std::memory_order_release);
    const auto until=juce::Time::getMillisecondCounter()+1500;
    do {
        if (shared(packet.stage).load(std::memory_order_acquire)==done) {
            audio=packet.audio; shared(packet.stage).store(free,std::memory_order_release); return true;
        }
        juce::Thread::sleep(1);
    } while (!stop.stop_requested() && isRunning() && juce::Time::getMillisecondCounter()<until);
    error="Plugin block timed out or export was cancelled";
    return false;
}

bool Vst3Live::verifyFixture(const juce::String& path,const juce::String& id,bool instrument) {
    Vst3Slot slot{"fixture",id,"Fixture",{},false};
    juce::String reason;
    auto live=start(object({{"plugin",path},{"class_id",id},{"instrument",instrument}}),slot,44100,reason);
    if (!live) return false;
    if (instrument) {
        int on=0, off=0;
        for (int chunk=0;chunk<12;++chunk) {
            for (int i=0;i<block;++i) {
                if ((chunk==1 && i>=32) || chunk==2 || (chunk==3 && i<96))
                    live->note(2,60,96,1);
                float l=0,r=0;
                live->tick(l,r,chunk*.01,120);
                if (chunk==4 && std::abs(l-.1875f)<.001f && std::abs(r-l)<.001f) ++on;
                if (chunk>=6 && l==0 && r==0) ++off;
            }
            juce::Thread::sleep(10);
        }
        return on>=block-8 && off==6*block;
    }
    // Pace blocks like a device. Read both channels through the actual callback-side bridge.
    int wet=0, dry=0, wrong=0;
    for (int chunk=0;chunk<15;++chunk) {
        if (chunk==8 && !live->child_.kill()) return false;
        for (int i=0;i<block;++i) {
            float left=.25f,right=-.125f;
            live->tick(left,right,chunk*.01,120);
            if (chunk>=4 && chunk<8)
                wet+=(std::abs(left-.125f)<.001f && std::abs(right+.0625f)<.001f);
            if (chunk>=11) {
                const bool fallback=std::abs(left-.25f)<.001f && std::abs(right+.125f)<.001f;
                dry+=fallback; wrong+=!fallback;
            }
        }
        juce::Thread::sleep(8);
    }
    return wet>=block && dry==4*block && wrong==0 && live->misses()>0;
}
} // namespace reidom::audio
