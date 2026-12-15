#include "Vst3Worker.h"
#include "Vst3ClassKey.h"
#include "../protocol/JsonUtils.h"
#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_audio_processors/juce_audio_processors.h>
#include <algorithm>
#include <cmath>

namespace reidom::audio {
namespace {
using namespace engine;
constexpr int blockSize=512;
constexpr double maxSeconds=600;
juce::var ok(juce::var result) { return object({{"ok",true},{"result",std::move(result)}}); }
juce::var error(const juce::String& code, const juce::String& message) {
    return object({{"ok",false},{"error",object({{"code",code},{"message",message}})}});
}

juce::var process(const juce::var& request, const juce::File& output) {
    const auto plugin=juce::File(stringProperty(request,"plugin"));
    const auto operation=stringProperty(request,"operation");
    if (!plugin.hasFileExtension(".vst3") || !plugin.exists())
        return error("invalid_plugin","Choose a local .vst3 file or bundle");
    juce::VST3PluginFormat format;
    juce::OwnedArray<juce::PluginDescription> descriptions;
    format.findAllTypesForFile(descriptions,plugin.getFullPathName());
    if (descriptions.size()>128) return error("plugin_classes","Too many classes in this plug-in bundle");
    if (operation=="probe") {
        juce::Array<juce::var> classes;
        for (const auto* desc : descriptions)
            classes.add(object({{"id",vst3ClassKey(*desc)},{"name",desc->name},
                {"maker",desc->manufacturerName},{"instrument",desc->isInstrument}}));
        return ok(object({{"classes",juce::var(classes)}}));
    }
    if (operation!="effect" && operation!="instrument") return error("invalid_operation","Unknown VST3 operation");
    const auto identifier=stringProperty(request,"class_id");
    const auto* selected=static_cast<const juce::PluginDescription*>(nullptr);
    for (const auto* desc : descriptions)
        if (vst3ClassKey(*desc)==identifier) selected=desc;
    const auto isInstrument=operation=="instrument";
    if (!selected || selected->isInstrument!=isInstrument)
        return error("class_changed","Plug-in class was not found or does not match the selected operation");
    juce::WavAudioFormat wav;
    std::unique_ptr<juce::AudioFormatReader> reader;
    auto rate=44100.0;
    auto duration=doubleProperty(request,"seconds",-1);
    if (!isInstrument) {
        auto stream=juce::File(stringProperty(request,"input")).createInputStream();
        if (stream) reader.reset(wav.createReaderFor(stream.release(),true));
        if (!reader || reader->numChannels<1 || reader->numChannels>2 || !std::isfinite(reader->sampleRate) ||
            reader->sampleRate<8000 || reader->sampleRate>192000)
            return error("invalid_wav","Choose a mono or stereo PCM WAV");
        rate=reader->sampleRate;
        duration=static_cast<double>(reader->lengthInSamples)/rate;
    }
    if (!std::isfinite(duration) || duration<=0 || duration>maxSeconds)
        return error("output_limit","Render length must be between zero and ten minutes");
    const auto tail=std::clamp(doubleProperty(request,"tail_seconds",2),0.0,10.0);
    if (!std::isfinite(tail)) return error("invalid_tail","Invalid tail length");
    const auto frames=static_cast<int>(std::ceil((duration+tail)*rate));
    struct Event { int sample, pitch, velocity, channel; };
    std::vector<Event> events;
    if (isInstrument) {
        const auto raw=property(request,"notes");
        const auto* notes=raw.getArray();
        if (!notes || notes->isEmpty() || notes->size()>16384)
            return error("note_limit","Instrument render requires 1–16384 notes");
        for (const auto& note : *notes) {
            const auto start=doubleProperty(note,"start",-1), end=doubleProperty(note,"end",-1);
            const auto pitch=intProperty(note,"pitch",-1), velocity=intProperty(note,"velocity",0),
                channel=intProperty(note,"channel",1);
            if (!std::isfinite(start) || !std::isfinite(end) || start<0 || end<=start || end>duration+1e-8 ||
                pitch<0 || pitch>127 || velocity<1 || velocity>127 || channel<1 || channel>16)
                return error("invalid_note","Invalid VST3 MIDI note");
            const auto first=static_cast<int>(std::llround(start*rate));
            events.push_back({first,pitch,velocity,channel});
            events.push_back({std::max(first+1,static_cast<int>(std::llround(end*rate))),pitch,0,channel});
        }
        std::ranges::stable_sort(events,[](const auto& a,const auto& b) {
            return a.sample!=b.sample ? a.sample<b.sample : a.velocity<b.velocity;
        });
    }
    struct PlayHead final : juce::AudioPlayHead {
        int sample=0;
        double rate=44100.0, bpm=120;
        juce::Optional<PositionInfo> getPosition() const override {
            PositionInfo p;
            p.setTimeInSamples(sample); p.setTimeInSeconds(sample/rate);
            p.setBpm(bpm); p.setPpqPosition(sample/rate*bpm/60); p.setIsPlaying(true);
            return p;
        }
    } head;
    juce::String failure;
    auto instance=format.createInstanceFromDescription(*selected,rate,blockSize,failure);
    if (!instance) return error("plugin_instance",failure.isEmpty() ? "Unable to start this plug-in" : failure);
    instance->disableNonMainBuses();
    const auto inputs=instance->getTotalNumInputChannels(), outputs=instance->getTotalNumOutputChannels();
    if ((isInstrument && (inputs!=0 || !instance->acceptsMidi())) || (!isInstrument && (inputs<1 || inputs>2)) ||
        outputs<1 || outputs>2) return error("unsupported_buses","Only mono/stereo instruments and insert effects are supported");
    head.rate=rate;
    instance->setPlayHead(&head);
    instance->setNonRealtime(true);
    instance->setRateAndBufferSizeDetails(rate,blockSize);
    instance->prepareToPlay(rate,blockSize);
    const auto latency=std::clamp(instance->getLatencySamples(),0,static_cast<int>(2*rate));
    if (latency!=instance->getLatencySamples()) return error("unsupported_latency","Plug-in latency exceeds two seconds");
    if (output.exists()) return error("output_exists","Temporary WAV already exists");
    auto stream=std::unique_ptr<juce::OutputStream>(output.createOutputStream());
    if (!stream) return error("output_write","Cannot create temporary WAV");
    auto writer=wav.createWriterFor(stream,juce::AudioFormatWriterOptions{}.withSampleRate(rate)
        .withNumChannels(outputs).withBitsPerSample(24));
    if (!writer) return error("output_write","Cannot initialize WAV writer");
    juce::AudioBuffer<float> block(std::max(inputs,outputs),blockSize);
    juce::MidiBuffer midi;
    std::size_t next=0;
    for (int at=0; at<frames+latency;) {
        const auto count=std::min(blockSize,frames+latency-at);
        block.setSize(std::max(inputs,outputs),count,false,false,true);
        block.clear(); midi.clear();
        if (reader && at<reader->lengthInSamples) {
            const auto readCount=std::min<int64_t>(count,reader->lengthInSamples-at);
            if (!reader->read(&block,0,static_cast<int>(readCount),at,true,inputs==2))
                return error("input_read","Unable to read WAV");
        }
        while (next<events.size() && events[next].sample<at+count) {
            const auto& note=events[next++];
            midi.addEvent(note.velocity ? juce::MidiMessage::noteOn(note.channel,note.pitch,static_cast<uint8_t>(note.velocity)) :
                juce::MidiMessage::noteOff(note.channel,note.pitch),note.sample-at);
        }
        head.sample=at;
        instance->processBlock(block,midi);
        for (int ch=0;ch<outputs;++ch) for (int index=0;index<count;++index)
            if (!std::isfinite(block.getSample(ch,index))) return error("invalid_audio","Plug-in produced non-finite audio");
        const auto skip=std::clamp(latency-at,0,count);
        if (skip<count && !writer->writeFromAudioSampleBuffer(block,skip,count-skip))
            return error("output_write","Unable to write rendered frames");
        at+=count;
    }
    writer.reset();
    instance->releaseResources();
    instance->setPlayHead(nullptr);
    instance.reset();
    return ok(object({{"frames",frames},{"sample_rate",rate},{"plugin",selected->name}}));
}
}

int runVst3Worker(const juce::File& request, const juce::File& result) {
    if (!request.existsAsFile() || request.getSize()>4*1024*1024 || result.exists()) return 2;
    juce::var data;
    const auto parsed=juce::JSON::parse(request.loadFileAsString(),data);
    const auto value=parsed.wasOk() && data.isObject() ? process(data,result.getSiblingFile("render.wav")) :
        error("worker_request","Invalid VST3 worker request");
    return result.replaceWithText(juce::JSON::toString(value,true)) ? 0 : 3;
}
} // namespace reidom::audio
