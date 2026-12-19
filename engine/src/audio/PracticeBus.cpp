#include "../core/ReidomEngine.h"
#include <algorithm>
#include <cmath>

namespace reidom::engine {
void ReidomEngine::publishPractice(std::shared_ptr<const PracticeMix> next) {
    if (auto old=practiceMix_.exchange(std::move(next))) practiceRetired_.push_back(std::move(old));
    // Release banks and join plug-in workers on the command thread, never the audio callback.
    std::erase_if(practiceRetired_,[](const auto& v){ return v.use_count()==1; });
}

void ReidomEngine::resetPracticeMidi() {
    std::scoped_lock lock(midiMutex_);
    practiceLease_.store(0);
    practiceHeld_.store(nullptr);
    practiceEvents_.clear();
    practiceOverflow_=false;
    practiceRelease_.store(juce::Time::getMillisecondCounterHiRes()*.001+.6);
}

juce::var ReidomEngine::practiceMidi(const juce::String& method) {
    if (method=="practice.midi_inputs") {
        std::vector<juce::var> names;
        for (const auto& device:juce::MidiInput::getAvailableDevices())
            if (audioDeviceManager_.isMidiInputDeviceEnabled(device.identifier)) names.emplace_back(device.name);
        return ok(object({{"inputs",array(names)}}));
    }
    const bool begin=method=="practice.midi_start", end=method=="practice.midi_end";
    if (!begin && !end && method!="practice.midi_read") return error("practice_action","Unknown MIDI command");
    if (begin) {
        if (recording_.load()) return error("recording_active","请先停止工程录音");
        resetPracticeMidi();
    }
    std::vector<PracticeKey> batch;
    double now;
    {
        std::scoped_lock lock(midiMutex_);
        now=juce::Time::getMillisecondCounterHiRes();
        if (!begin && practiceLease_.load()<=now) return error("midi_timeout","试奏 MIDI 连接已超时");
        practiceLease_.store(end || practiceOverflow_ ? 0 : now+3000);
        if (end || practiceOverflow_) {
            practiceHeld_.store(nullptr);
            practiceRelease_.store(now*.001+.6);
        }
        if (practiceOverflow_) return error("midi_full","MIDI 事件过多，录制已停止");
        batch.swap(practiceEvents_);
    }
    std::vector<juce::var> events;
    for (const auto& e:batch)
        events.push_back(object({{"id",static_cast<juce::int64>(e.id)},{"pitch",e.pitch},
            {"velocity",e.velocity},{"channel",e.channel},{"time",e.time}}));
    return ok(object({{"now",now},{"events",array(events)}}));
}

juce::var ReidomEngine::practice(const juce::var& req) {
    const auto method=stringProperty(req,"method"), session=stringProperty(req,"session");
    if (session.isEmpty() || session.length()>80) return error("practice_session","Invalid audition session");
    if (method=="practice.begin") {
        if (practiceSession_!=session) { resetPracticeMidi(); practiceSession_=session; publishPractice({}); }
        return ok({});
    }
    if (session!=practiceSession_) return error("practice_closed","Practice window changed");
    if (method=="practice.close") { resetPracticeMidi(); practiceSession_.clear(); publishPractice({}); return ok({}); }
    if (method.startsWith("practice.midi_")) return practiceMidi(method);
    const auto old=practiceMix_.load();
    if (method=="practice.select") {
        auto mix=std::make_shared<PracticeMix>();
        const auto id=stringProperty(req,"instrument");
        if (id=="vst3") {
            const auto file=reidom::audio::vst3Grant(stringProperty(req,"grant"));
            if (!file.existsAsFile() || file.getSize()>8192) return error("practice_grant","Select the local VST3 instrument again");
            const auto grant=juce::JSON::parse(file);
            if (!file.deleteFile() || stringProperty(grant,"practice_session")!=session || !boolProperty(grant,"instrument"))
                return error("practice_grant","Invalid instrument selection");
            reidom::audio::Vst3Slot slot; slot.plugin=stringProperty(grant,"class_id");
            juce::String reason;
            mix->plugin=reidom::audio::Vst3Live::start(grant,slot,sampleRate_.load(),reason);
            if (!mix->plugin) return error("practice_plugin",reason);
        } else if (id=="soundfont") {
            const auto sf=property(req,"soundfont");
            if (stringProperty(sf,"pack_id").isEmpty()) return error("practice_bank","Choose an installed preset");
            if (const auto err=reidom::audio::readSoundFont(sf,mix->font)) return error("practice_bank",*err);
        } else {
            mix->font=reidom::audio::starterInstrument(id);
            if (!mix->font.bank && !juce::StringArray{"piano","lead","pad","guitar","bass","drums"}.contains(id))
                return error("practice_sound","Unknown instrument");
            mix->voice=voiceForInstrument(id,{});
        }
        mix->transition=audio::transitionFor(id);
        mix->reset=++practiceSerial_;
        publishPractice(mix);return ok({});
    }
    if (!old) return method=="practice.stop"?ok({}):error("practice_sound","Select a practice instrument");
    if (method=="practice.stop") {
        auto mix=std::make_shared<PracticeMix>(*old);mix->notes.clear();mix->sequence={};mix->end=0;mix->reset=++practiceSerial_;publishPractice(mix);return ok({});
    }
    if (method!="practice.notes") return error("practice_action","Unknown practice command");
    if (!audioDeviceManager_.getCurrentAudioDevice()) return error("audio_unavailable","请在设备设置中选择音频输出");
    if (old->plugin && (!old->plugin->isRunning() || !old->plugin->rateMatches(sampleRate_.load())))
        return error("practice_plugin","请重新载入 VST3 乐器");
    const auto list=property(req,"notes");
    if (!list.isArray() || list.getArray()->size()>64) return error("practice_notes","Expected at most 64 notes");
    const double now=juce::Time::getMillisecondCounterHiRes()*.001;
    auto mix=std::make_shared<PracticeMix>(*old);
    mix->bpm=std::clamp(doubleProperty(req,"tempo",120),20.0,300.0);
    std::erase_if(mix->notes,[&](const auto& n){return n.start+n.length+n.release<=now;});
    for (const auto& v:*list.getArray()) {
        const auto pitch=intProperty(v,"pitch",-1), vel=intProperty(v,"velocity",-1);
        const auto d=doubleProperty(v,"duration",-1), delay=doubleProperty(v,"delay",0);
        if (pitch<0 || pitch>127 || vel<1 || vel>127 || !(d>0 && d<=90 && delay>=0 && delay<=.3))
            return error("practice_note","Invalid audition note");
        if (mix->notes.size()>=64) mix->notes.erase(mix->notes.begin());
        mix->notes.push_back({pitch,vel,now+delay,d,++practiceSerial_});
        auto& n = mix->notes.back();
        n.channel = std::clamp(intProperty(v,"channel",1),1,16);
        n.layer.sequence=mix->sequence[n.channel-1][n.pitch]++;
        if (auto failure=audio::readPerformance(property(v,"performance"),n.performance))
            return error("invalid_performance",*failure);
        if (n.performance) {
            n.length=audio::phraseLength(n.performance,d*n.performance->gate+n.performance->sustain*60/mix->bpm);
            for (auto it=mix->notes.rbegin()+1; it!=mix->notes.rend(); ++it) {
                if (it->channel!=n.channel || audio::voiceId(it->performance)!=audio::voiceId(n.performance)) continue;
                if (n.start>it->start && std::abs(n.start-it->start-it->length)<=15/mix->bpm &&
                    audio::mayJoin(it->performance,n.performance,n.start-it->start-it->length)) {
                    const auto overlap = audio::connectNotes(it->performance,it->gesture,it->pitch,
                        n.performance,n.gesture,n.pitch,n.length,n.start-it->start,mix->transition);
                    if (overlap>0) it->length=n.start-it->start+overlap;
                }
                break;
            }
        }
    }
    for(auto& n:mix->notes) {
        if(n.start>=now && mix->font.bank) {
            n.legato=std::ranges::any_of(mix->notes,[&](const auto& other){
                return other.channel==n.channel && audio::voiceId(other.performance)==audio::voiceId(n.performance)
                    && (audio::voiceId(n.performance).isEmpty() || other.pitch!=n.pitch)
                    && audio::mayJoin(other.performance,n.performance,n.start-other.start-other.length)
                    && other.start<n.start && other.start+other.length>n.start+1e-9;
            });
            n.release=audio::soundFontRelease(mix->font,n.pitch,n.velocity,n.legato,n.layer,n.length);
            if(n.layer.chokeGroup)
                for(auto& other:mix->notes) if(other.channel==n.channel)
                    other.layer.chokeBy(n.layer,n.start-other.start);
        }
        mix->end=std::max(mix->end,n.start+n.length+n.release+(mix->plugin?.6:.01));
    }
    publishPractice(mix);return ok({});
}

void ReidomEngine::renderPractice(float* const* out,int channels,int count) {
    const auto mix=practiceMix_.load();
    if (!mix) { practiceNextSample_=0; practicePeak_.store(0,std::memory_order_relaxed); return; }
    const auto wall=juce::Time::getMillisecondCounterHiRes()*.001,rate=sampleRate_.load();
    if (mix->reset!=practiceAudioReset_) { if (mix->plugin) mix->plugin->flush(); practiceAudioReset_=mix->reset; }
    const auto held=practiceLease_.load()>wall*1000 ? practiceHeld_.load() : nullptr;
    const bool live=held && std::ranges::any_of(*held,[&](auto& k){return !k.released || k.silentAt>wall;});
    if ((!live && wall>mix->end && (!mix->plugin || wall>practiceRelease_.load())) || rate<=0 || (mix->plugin && !mix->plugin->rateMatches(rate))) {
        practiceNextSample_=0; practicePeak_.store(0,std::memory_order_relaxed); return;
    }
    const auto block=static_cast<double>(count)/rate;
    const auto now=std::abs(practiceNextSample_-wall)<=std::max(.008,2*block)
        ? practiceNextSample_ : wall;
    practiceNextSample_=now+block;
    float peak=0;
    for(int i=0;i<count;++i) {
        const auto at=now+i/rate;float l=0,r=0;
        for(const auto& n:mix->notes) {
            const auto age=at-n.start;
            if (age<0 || age>=n.length+n.release) continue;
            if (mix->plugin) mix->plugin->note(n.channel,n.pitch,n.velocity,n.id);
            else {
                double phase=age, gain=.17*n.velocity/127.;
                if (n.performance) audio::applyPerformance(*n.performance,n.gesture,age,n.length,phase,gain);
                auto layer=n.layer;
                layer.dynamics=audio::dynamicsAt(n.performance,age/n.length,0.);
                (mix->font.bank ?
                    audio::soundFontVoice(mix->font,n.pitch,n.velocity,age,n.length,phase,n.legato,layer):
                    oscillator(mix->voice,n.pitch,age,n.length,phase)).add(l,r,gain);
            }
        }
        if (live) for (const auto& key:*held) {
            const double age=at-key.time*.001;
            if (age<0 || (key.released && (key.silentAt<=at || mix->plugin || !mix->font.bank))) continue;
            if (mix->plugin) mix->plugin->note(key.channel,key.pitch,key.velocity,key.id | (1ULL<<62));
            else (mix->font.bank ?
                audio::soundFontVoice(mix->font,key.pitch,key.velocity,age,
                    key.released ? key.released-key.time*.001 : age+1.,age,key.legato,key.layer):
                oscillator(mix->voice,key.pitch,age,300.,age)).add(l,r,.17*key.velocity/127.);
        }
        if (mix->plugin) { mix->plugin->tick(l,r,0,mix->bpm,true,at,true); l*=.35f; r*=.35f; }
        peak=std::max({peak,std::abs(l),std::abs(r)});
        out[0][i]=std::tanh(l);if(channels>1)out[1][i]=std::tanh(r);
    }
    practicePeak_.store(peak,std::memory_order_relaxed);
}
} // namespace reidom::engine
