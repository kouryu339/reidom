#include "Vst3Live.h"
#include "Vst3ClassKey.h"
#include "../protocol/JsonUtils.h"
#include <juce_audio_processors/juce_audio_processors.h>
#include <cmath>
#include <thread>
#ifdef _WIN32
 #define NOMINMAX
 #include <windows.h>
 #include <mmsystem.h>
#endif

namespace reidom::audio {
namespace {
using namespace vst3;
using namespace engine;

class PluginWindow final : public juce::DocumentWindow {
public:
    explicit PluginWindow(juce::AudioProcessorEditor* editor)
        : juce::DocumentWindow(editor->getAudioProcessor()->getName(),juce::Colours::darkgrey,
                               juce::DocumentWindow::closeButton) {
        setUsingNativeTitleBar(true);
        setContentOwned(editor,true);
        centreWithSize(getWidth(),getHeight());
    }
    void closeButtonPressed() override { setVisible(false); }
};

class LiveService final : public juce::Timer, public juce::AudioPlayHead {
public:
    LiveService(Channel& sharedChannel,juce::AudioPluginInstance& processor,juce::File directory,bool isInstrument)
        : channel(sharedChannel),instance(processor),folder(std::move(directory)),instrument(isInstrument) {
        rate=channel.sampleRate;
#ifdef _WIN32
        parent=OpenProcess(SYNCHRONIZE,FALSE,channel.parent);
#endif
    }
    ~LiveService() override {
        stopTimer();
        worker.request_stop();
        if (worker.joinable()) worker.join();
        setOnline(false);
        instance.setPlayHead(nullptr);
        window.reset();
#ifdef _WIN32
        if(parent) CloseHandle(parent);
#endif
    }
    void start() {
        startTimer(12);
        worker=std::jthread([this](std::stop_token stop){run(stop);});
        setOnline(true);
    }
    juce::Optional<PositionInfo> getPosition() const override {
        PositionInfo pos;
        pos.setTimeInSamples(frame); pos.setTimeInSeconds(seconds);
        pos.setPpqPosition(beat); pos.setBpm(bpm); pos.setIsPlaying(playing);
        return pos;
    }
private:
    void setOnline(bool on) { shared(channel.online).store(on?1:0,std::memory_order_release); }
    void run(std::stop_token stop) {
#ifdef _WIN32
        timeBeginPeriod(1);
#endif
        juce::AudioBuffer<float> audio(2,block);
        juce::MidiBuffer midi;
        midi.ensureSize(64 * 1024);
        bool failed=false;
        uint32_t previous=0;
        bool recover=false;
        while (!stop.stop_requested() && !shared(channel.stop).load(std::memory_order_acquire)) {
            Packet* packet=nullptr;
            for (auto& candidate : channel.packets)
                if (shared(candidate.stage).load(std::memory_order_acquire)==waiting &&
                    (!packet || static_cast<int32_t>(candidate.sequence-packet->sequence)<0))
                    packet=&candidate;
            if (!packet) { juce::Thread::sleep(1); continue; }
            shared(packet->stage).store(processing,std::memory_order_release);
            beat=packet->beat; bpm=packet->bpm;
            seconds=packet->seconds; playing=packet->playing!=0;
            frame=static_cast<int64_t>(std::llround(seconds*rate));
            for (int ch=0;ch<2;++ch) audio.copyFrom(ch,0,packet->audio[ch].data(),block);
            midi.clear();
            {
                const juce::ScopedLock lock(instance.getCallbackLock());
                const auto discontinuity=previous && packet->sequence!=previous+1;
                previous=packet->sequence;
                if (discontinuity || recover) instance.reset();
                if (instrument) {
                    const auto& blockMidi=packet->midi;
                    const auto send=[&](int index,int value,int at) {
                        if(index>=16*laneCount || at>=block || value<0) return;
                        const int midiChannel=index/laneCount+1, lane=index%laneCount;
                        if(lane==bend) midi.addEvent(juce::MidiMessage::pitchWheel(midiChannel,value&16383),at);
                        else if(lane==pressure) midi.addEvent(juce::MidiMessage::channelPressureChange(midiChannel,value&127),at);
                        else if(lane==keyswitch) {
                            midi.addEvent(juce::MidiMessage::noteOn(midiChannel,value&127,uint8_t{100}),at);
                            midi.addEvent(juce::MidiMessage::noteOff(midiChannel,value&127),at);
                        } else {
                            constexpr int cc[]={1,7,11,64};
                            midi.addEvent(juce::MidiMessage::controllerEvent(midiChannel,cc[lane],value&127),at);
                        }
                    };
                    const bool restore=discontinuity || recover;
                    if (restore || blockMidi.reset) {
                        for (int channel=1;channel<=16;++channel) {
                            midi.addEvent(juce::MidiMessage::allNotesOff(channel),0);
                            midi.addEvent(juce::MidiMessage::allSoundOff(channel),0);
                        }
                        if(!blockMidi.reset) for(int i=0;i<16*laneCount;++i)
                            send(i,blockMidi.current[i],0);
                        if (!blockMidi.reset) for (int key=0;key<midiKeys;++key)
                            if (const auto velocity=blockMidi.held[key])
                                midi.addEvent(juce::MidiMessage::noteOn(key/128+1,key%128,velocity),0);
                    }
                    recover=blockMidi.reset!=0;
                    if(!recover) for(size_t i=0;i<std::min<size_t>(blockMidi.controlCount,blockMidi.controls.size());++i) {
                        const auto& change=blockMidi.controls[i];
                        if(change.frame || !restore) send(change.index,change.value,change.frame);
                    }
                    if (!recover) for (uint32_t i=0;i<std::min<size_t>(blockMidi.count,blockMidi.events.size());++i) {
                        const auto& event=blockMidi.events[i];
                        const auto ch=event.key/128+1, pitch=event.key%128;
                        midi.addEvent(event.velocity ? juce::MidiMessage::noteOn(ch,pitch,event.velocity)
                            : juce::MidiMessage::noteOff(ch,pitch),event.frame);
                    }
                }
                // JUCE's process buffer must match the configured output bus count.
                float* channels[]{audio.getWritePointer(0),audio.getWritePointer(1)};
                juce::AudioBuffer<float> bus(channels,instance.getTotalNumOutputChannels(),block);
                instance.processBlock(bus,midi);
                if (bus.getNumChannels()==1) audio.copyFrom(1,0,audio,0,0,block);
                failed=instance.getLatencySamples()!=static_cast<int>(channel.latency);
            }
            for (int ch=0;ch<2;++ch) for (int i=0;i<block;++i) {
                const auto sample=audio.getSample(ch,i);
                if (!std::isfinite(sample)) failed=true;
                packet->audio[ch][i]=std::isfinite(sample) ? std::clamp(sample,-32.0f,32.0f) : 0.0f;
            }
            if (failed) { setOnline(false); shared(channel.stop).store(1); break; }
            shared(channel.heartbeat).fetch_add(1,std::memory_order_relaxed);
            shared(packet->stage).store(done,std::memory_order_release);
        }
#ifdef _WIN32
        timeEndPeriod(1);
#endif
    }
    void timerCallback() override {
        bool noParent=false;
#ifdef _WIN32
        noParent=channel.parent!=0 && (!parent || WaitForSingleObject(parent,0)==WAIT_OBJECT_0);
#endif
        if (noParent || shared(channel.stop).load(std::memory_order_acquire)) {
            juce::MessageManager::getInstance()->stopDispatchLoop(); return;
        }
        const auto control=shared(channel.request).load(std::memory_order_acquire);
        if (control==none) return;
        bool success=false;
        if (control==showEditor && instance.hasEditor()) {
            if (!window)
                if (auto* editor=instance.createEditorAndMakeActive())
                    window=std::make_unique<PluginWindow>(editor);
            if (window) { window->setVisible(true); window->toFront(true); success=true; }
        } else if (control==closeEditor) {
            window.reset(); success=true;
        } else if (control==saveState) {
            juce::MemoryBlock bytes;
            {
                const juce::ScopedLock lock(instance.getCallbackLock());
                instance.getStateInformation(bytes);
            }
            success=bytes.getSize()<=maxStateBytes &&
                folder.getChildFile("state.txt").replaceWithText(juce::Base64::toBase64(bytes.getData(),bytes.getSize()));
        }
        shared(channel.request).store(none,std::memory_order_release);
        shared(channel.outcome).store(success?1:2,std::memory_order_release);
    }
    Channel& channel;
    juce::AudioPluginInstance& instance;
    juce::File folder;
    const bool instrument;
    double rate=44100, beat=0, bpm=120, seconds=0;
    bool playing=false;
    int64_t frame=0;
    std::jthread worker;
    std::unique_ptr<PluginWindow> window;
#ifdef _WIN32
    HANDLE parent=nullptr;
#endif
};
}

int runVst3Live(const juce::File& directory) {
    const auto fail=[&](const juce::String& reason) { directory.getChildFile("error.txt").replaceWithText(reason); return 2; };
    const auto request=directory.getChildFile("request.json"), audioFile=directory.getChildFile("audio.bin");
    if (!request.existsAsFile() || request.getSize()>400*1024 || audioFile.getSize()!=sizeof(Channel))
        return fail("Invalid live VST3 session");
    const auto config=juce::JSON::parse(request);
    const auto name=stringProperty(config,"plugin"), id=stringProperty(config,"class_id");
    if (!juce::File::isAbsolutePath(name) || !name.endsWithIgnoreCase(".vst3"))
        return fail("Invalid local VST3 file");
    juce::MemoryMappedFile map(audioFile,juce::MemoryMappedFile::readWrite);
    auto* channel=static_cast<Channel*>(map.getData());
    if (!channel || map.getSize()!=sizeof(Channel) || channel->signature!=magic ||
        !std::isfinite(channel->sampleRate) || channel->sampleRate<8000 || channel->sampleRate>192000)
        return fail("Invalid shared VST3 channel");
    juce::VST3PluginFormat format;
    juce::OwnedArray<juce::PluginDescription> descriptions;
    format.findAllTypesForFile(descriptions,name);
    const auto instrument=boolProperty(config,"instrument");
    const juce::PluginDescription* found=nullptr;
    for (const auto* entry : descriptions)
        if (vst3ClassKey(*entry)==id && entry->isInstrument==instrument) { found=entry; break; }
    if (!found) return fail("A compatible VST3 plug-in was not found");
    juce::String reason;
    auto instance=format.createInstanceFromDescription(*found,channel->sampleRate,block,reason);
    if (!instance) return fail(reason.isEmpty()?"Unable to load effect":reason);
    instance->disableNonMainBuses();
    const auto inputs=instance->getTotalNumInputChannels(), outputs=instance->getTotalNumOutputChannels();
    if (instrument ? (inputs!=0 || outputs<1 || outputs>2 || !instance->acceptsMidi())
                   : (inputs!=2 || outputs!=2))
        return fail(instrument ? "VST3 instruments need MIDI input and mono or stereo audio output"
                               : "VST3 effects require stereo input and stereo output");
    const auto state=stringProperty(config,"state_base64");
    if (state.isNotEmpty()) {
        juce::MemoryOutputStream decoded;
        if (!juce::Base64::convertFromBase64(decoded,state) || decoded.getDataSize()>maxStateBytes)
            return fail("Invalid VST3 state");
        instance->setStateInformation(decoded.getData(),static_cast<int>(decoded.getDataSize()));
    }
    instance->setNonRealtime(boolProperty(config,"offline"));
    instance->setRateAndBufferSizeDetails(channel->sampleRate,block);
    instance->prepareToPlay(channel->sampleRate,block);
    const auto latency=instance->getLatencySamples();
    if (latency<0 || latency>maxLatency) return fail("This effect reports more than 4096 samples of latency");
    channel->latency=static_cast<uint32_t>(latency);
    channel->hasEditor=instance->hasEditor()?1:0;
    {
        LiveService service(*channel,*instance,directory,instrument);
        instance->setPlayHead(&service);
        service.start();
        juce::MessageManager::getInstance()->runDispatchLoop();
    }
    instance->releaseResources();
    return 0;
}
} // namespace reidom::audio
