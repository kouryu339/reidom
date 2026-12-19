#include "../core/ReidomEngine.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <set>
#include <utility>

#include "../audio/DeviceSettings.h"
#include "NoteSchedule.h"
#include "../core/SplitNotes.h"
#include "../core/TimelineMap.h"
#include "../core/ProjectTiming.h"
#include "../protocol/JsonUtils.h"

namespace reidom::engine {

BuiltinVoice ReidomEngine::voiceForInstrument(const juce::String& instrument, const juce::String& role) {
    // An explicit built-in choice takes precedence over the track's musical role.
    const auto id = instrument.toLowerCase();
    if (id == "piano" || id == "sampler" || id == "soundfont") return BuiltinVoice::piano;
    if (id == "drums" || id == "drum-kit") return BuiltinVoice::drums;
    if (id == "bass" || id == "electric-bass") return BuiltinVoice::bass;
    if (id == "guitar" || id == "electric-guitar") return BuiltinVoice::guitar;
    if (id == "pad" || id == "warm-pad") return BuiltinVoice::pad;
    if (id == "lead" || id == "synth-lead" || id == "soft-synth-lead") return BuiltinVoice::lead;
    const auto value = (instrument + " " + role).toLowerCase();
    if (value.contains("drum") || value.contains("percussion")) return BuiltinVoice::drums;
    if (value.contains("bass")) return BuiltinVoice::bass;
    if (value.contains("guitar")) return BuiltinVoice::guitar;
    if (value.contains("pad") || value.contains("string")) return BuiltinVoice::pad;
    if (value.contains("lead") || value.contains("synth")) return BuiltinVoice::lead;
    return BuiltinVoice::piano;
}

void ReidomEngine::rebuildAudioSnapshot() {
    reconcileVst3();
    auto next = std::make_shared<AudioSnapshot>();
    next->generation = ++snapshotGeneration_;
    next->bus=project_.master.bus;
    if(next->bus.limiter) next->tailSeconds=.05;
    for(const auto& fx:next->bus.effects)
        if(fx.reverbEnabled || fx.delayEnabled) next->tailSeconds=4.;
    next->masterGain = project_.master.mute ? 0.0 : project_.master.volume;
    next->timeline = makeProjectTimeline(project_).value_or(TimelineMap{});
    next->loop = project_.transport.loop;
    next->metronome = project_.transport.metronome;
    next->endBeat = std::max(1.0, projectEnd());
    next->loopStartBeat = std::clamp(project_.transport.loopStartBeat, 0.0, next->endBeat);
    next->loopEndBeat = project_.transport.loopEndBeat > next->loopStartBeat
        ? std::min(project_.transport.loopEndBeat, next->endBeat)
        : next->endBeat;
    const auto anySolo = std::ranges::any_of(project_.tracks, &Track::solo);
    for (const auto& track : project_.tracks) {
        RenderTrack renderTrack;
        renderTrack.id = track.id;
        renderTrack.audible = !track.mute && (!anySolo || track.solo);
        renderTrack.routing=track.routing;
        renderTrack.voices=track.voices;
        renderTrack.transition=audio::transitionFor(track.instrument);
        if(renderTrack.audible && track.routing.send>0) next->tailSeconds=4.;
        renderTrack.effects = track.effects;
        renderTrack.gainFades = track.gainFades;
        renderTrack.gainPoints = track.gainPoints;
        renderTrack.sampler = track.sampler;
        renderTrack.drumSamples = track.drumSamples;
        renderTrack.soundFont = track.soundFont.bank ? track.soundFont : reidom::audio::starterInstrument(track.instrument);
        renderTrack.vst3 = track.vst3;
        renderTrack.vst3Instrument = track.vst3Instrument;
        renderTrack.instrument = liveInsert(track,true);
        renderTrack.volume = track.volume;
        renderTrack.pan = track.pan;
        if (renderTrack.audible)
            renderTrack.insert = liveInsert(track);
        if (renderTrack.insert || renderTrack.instrument) next->tailSeconds=std::max(next->tailSeconds,4.0);
        if(renderTrack.audible && (track.effects.reverbEnabled || track.effects.delayEnabled)) next->tailSeconds=4.0;
        if (track.arm) {
            next->recordTargets.push_back({
                track.id,
                voiceForInstrument(track.instrument, track.role),
                track.volume,
                track.pan,
                track.monitor,
            });
        }
        const auto voice = voiceForInstrument(track.instrument, track.role);
        if (renderTrack.audible) {
            reidom::audio::readMidiPlayback(renderTrack, track.midiEvents);
            forEachSoundingNote(project_,track.id,
                [&](const Note& note, const Clip& clip, double start, double end, double clipEnd) {
                    renderTrack.notes.push_back({
                        start,
                        end,
                        note.pitch,
                        track.volume * (static_cast<double>(note.velocity) / 127.0),
                        track.pan,
                        voice,
                        note.channel,
                        clipEnd,
                    });
                    renderTrack.notes.back().velocity=note.velocity;
                    renderTrack.notes.back().performance = note.performance;
                    if(note.performance && note.performance->articulation.isNotEmpty()) {
                        const auto found=track.switches.find(note.performance->articulation);
                        if(found!=track.switches.end()) renderTrack.notes.back().layer.articulation=found->second;
                    }
                    renderTrack.notes.back().sourceClip = clip.id;
                });
        }
        std::stable_sort(renderTrack.notes.begin(),renderTrack.notes.end(),[](const auto& a,const auto& b){return a.startBeat<b.startBeat;});
        reidom::audio::prepareMidiNotes(renderTrack,next->timeline);
        double latestEnd = 0;
        for (const auto& note : renderTrack.notes) {
            latestEnd=std::max(latestEnd,note.audibleEndBeat); renderTrack.noteEndPrefix.push_back(latestEnd);
            if(note.releaseSeconds>0) next->releaseEndBeat=std::max(next->releaseEndBeat,note.audibleEndBeat);
        }
        next->tracks.push_back(std::move(renderTrack));
    }
    const bool warm=realtimeEnabled_ && std::ranges::any_of(next->tracks,[](const auto& track) {
        return track.audible && audio::mappedBankBytes(track.soundFont) && !track.notes.empty();
    });
    // Keep ownership until active renderers release the previous generation.
    auto previous=audioSnapshot_.exchange(std::move(next));
    if(previous && previous.use_count()>1) retiredSnapshots_.push_back(std::move(previous));
    if(warm) {
        if(!readAheadWorker_.joinable())
            readAheadWorker_=std::jthread([this](std::stop_token stop){runReadAhead(stop);});
        readAheadWake_.signal();
    }
}

void ReidomEngine::resetTransport() {
    previewNote_.store(nullptr);
    playing_.store(false);
    recording_.store(false);
    playheadBeats_.store(0.0);
    project_.transport.playing = false;
    project_.transport.recording = false;
    project_.transport.position = "001.1.1";
    recordingStartState_.reset();
    recordedInTake_ = false;
    droppedMidiNotes_.store(0);
    effectsResetRequested_.store(true);
    std::scoped_lock midiLock(midiMutex_);
    activeMidiNotes_.clear();
    pendingMidiNotes_.clear();
    liveMidiNotes_.store(std::make_shared<const std::vector<LiveMidiNote>>());
}


double ReidomEngine::beatsFromPosition(const juce::String& position) const {
    const auto parts = juce::StringArray::fromTokens(position, ".", {});
    if (parts.size() < 2)
        return 0.0;
    const auto bar = std::max(1, parts[0].getIntValue());
    const auto beat = std::max(1, parts[1].getIntValue());
    const auto subdivision = parts.size() > 2 ? std::max(1, parts[2].getIntValue()) : 1;
    if (auto snapshot = audioSnapshot_.load()) return snapshot->timeline.beatAtPosition({bar,beat,subdivision});
    return TimelineMap::fixedBeat({bar,beat,subdivision}, project_.numerator, project_.denominator);
}

juce::String ReidomEngine::positionFromBeats(double value) const {
    const auto snapshot = audioSnapshot_.load();
    const auto position = snapshot ? snapshot->timeline.positionAt(value) :
        TimelineMap::fixedPosition(value, project_.numerator, project_.denominator);
    return juce::String(position.bar).paddedLeft('0', 3) + "." + juce::String(position.beat) + "." + juce::String(position.part);
}

double ReidomEngine::oscillator(BuiltinVoice voice, int pitch, double elapsedSeconds, double durationSeconds,
                               double phaseSeconds) {
    constexpr auto twoPi = juce::MathConstants<double>::twoPi;
    const auto frequency = 440.0 * std::pow(2.0, (pitch - 69) / 12.0);
    const auto phaseTime = phaseSeconds < 0.0 ? elapsedSeconds : phaseSeconds;
    const auto phase = twoPi * frequency * phaseTime;
    const auto attack = std::min(1.0, elapsedSeconds / (voice == BuiltinVoice::pad ? 0.18 : 0.008));
    const auto releaseTime = voice == BuiltinVoice::pad ? 0.3 : 0.08;
    const auto release = std::min(1.0, std::max(0.0, durationSeconds - elapsedSeconds) / releaseTime);
    const auto envelope = attack * release;
    if (voice == BuiltinVoice::drums) {
        if (pitch == 35 || pitch == 36) {
            const auto swept = 49.0 * elapsedSeconds + 5.0 * (1.0 - std::exp(-32.0 * elapsedSeconds));
            return std::exp(-17.0 * elapsedSeconds) * std::sin(twoPi * swept);
        }
        const auto texture = std::sin(twoPi * (1941.0 * elapsedSeconds +
            3.0 * std::sin(twoPi * 683.0 * elapsedSeconds)));
        if (pitch == 38 || pitch == 39 || pitch == 40)
            return std::exp(-23.0 * elapsedSeconds) *
                (texture * 0.56 + std::sin(twoPi * 182.0 * elapsedSeconds) * 0.36);
        const auto decay = pitch == 46 ? 12.0 : 57.0;
        return std::exp(-decay * elapsedSeconds) * texture * 0.38;
    }
    if (voice == BuiltinVoice::bass)
        return envelope * (std::sin(phase) >= 0.0 ? 0.72 : -0.72);
    if (voice == BuiltinVoice::guitar) {
        const auto saw = 2.0 * (frequency * phaseTime - std::floor(frequency * phaseTime + 0.5));
        return envelope * std::exp(-elapsedSeconds * 1.5) * (0.58 * saw + 0.32 * std::sin(phase));
    }
    if (voice == BuiltinVoice::pad)
        return envelope * (0.52 * std::sin(phase) + 0.24 * std::sin(phase * 0.501) + 0.18 * std::sin(phase * 1.997));
    if (voice == BuiltinVoice::lead)
        return envelope * (0.72 * std::sin(phase) + 0.2 * std::sin(phase * 2.0));
    return envelope * std::exp(-elapsedSeconds * 2.2) *
        (0.72 * std::sin(phase) + 0.2 * std::sin(phase * 2.01) + 0.08 * std::sin(phase * 3.99));
}

void ReidomEngine::audioDeviceIOCallbackWithContext(const float* const*, int,
                                      float* const* outputs, int numOutputs,
                                      int numSamples,
                                      const juce::AudioIODeviceCallbackContext&) {
    const audio::CallbackLoad::Scope measurement{callbackLoad_,numSamples,sampleRate_.load()};
    const juce::ScopedNoDenormals noDenormals;
    for (int channel = 0; channel < numOutputs; ++channel)
        juce::FloatVectorOperations::clear(outputs[channel], numSamples);
    const auto reset = effectsResetRequested_.exchange(false);
    if (reset) {
        tailRemainingSamples_=0;
        for (auto& processor : trackEffectProcessors_)
            processor.reset();
    }
    if (numOutputs == 0)
        return;
    renderPractice(outputs,numOutputs,numSamples);
    const auto snapshot = audioSnapshot_.load();
    if (!snapshot)
        return;
    if (reset) {
        mixBus_.reset();
        outputDetector_.reset();
        loudness_=audio::Loudness(sampleRate_.load());
        for (auto& line : insertDelays_) line.reset();
        clickDelay_.reset();
        for (const auto& track : snapshot->tracks) {
            if (track.insert) track.insert->flush();
            if (track.instrument) track.instrument->flush();
        }
    }
    mixBus_.configure(snapshot->bus);
    if(limiterActive_!=snapshot->bus.limiter) {
        limiterActive_=snapshot->bus.limiter;
        mixBus_.reset();
    }
    const auto liveNotes = liveMidiNotes_.load();
    const auto preview = previewNote_.load();
    const auto wallTime = juce::Time::getMillisecondCounterHiRes() * 0.001;
    const auto previewActive = preview && wallTime < preview->started + preview->duration;
    const bool liveActive=liveNotes && std::ranges::any_of(*liveNotes,[&](auto& key){
        return !key.released || key.silentAt>wallTime;
    });
    const auto hasSource=playing_.load() || liveActive || previewActive;
    if(hasSource)tailRemainingSamples_=snapshot->tailSeconds*sampleRate_.load();
    else tailRemainingSamples_=std::max(0.0,tailRemainingSamples_-numSamples);
    if (!hasSource && tailRemainingSamples_<=0) {
        masterPeak_.store(0.0f); truePeak_.store(0); momentary_.store(-160);
        for (auto& peak : trackPeaks_) peak.store(0.0f);
        return;
    }
    std::array<float,kMaxRealtimeTracks> peaks{};
    float masterPeak = 0.0f;
    const auto configuredTrackCount = std::min(
        snapshot->tracks.size(), trackEffectProcessors_.size());
    for (std::size_t index = 0; index < configuredTrackCount; ++index)
        trackEffectProcessors_[index].configure(snapshot->tracks[index].effects);

    auto initialBeat = playheadBeats_.load();
    auto beat = initialBeat;
    const auto rate = sampleRate_.load();
    int maximumLatency=0;
    std::array<reidom::audio::Vst3Live*, kMaxRealtimeTracks> inserts{}, instruments{};
    std::array<int,kMaxRealtimeTracks> trackLatency{};
    for (std::size_t i=0;i<configuredTrackCount;++i) {
        const auto owner=snapshot->tracks[i].audible ? snapshot->tracks[i].id.hashCode64() : 0;
        if (insertDelayOwner_[i]!=owner) { insertDelayOwner_[i]=owner; insertDelays_[i].reset(); }
        if (const auto& insert=snapshot->tracks[i].insert; insert && insert->rateMatches(rate)) {
            inserts[i]=insert.get();
            trackLatency[i] += insert->latency();
        }
        const auto& track=snapshot->tracks[i];
        if (const auto& instrument=track.instrument; instrument && !track.vst3Instrument.bypass && instrument->rateMatches(rate)) {
            instruments[i]=instrument.get();
            if (track.audible) trackLatency[i] += instrument->latency();
        }
        maximumLatency=std::max(maximumLatency,trackLatency[i]);
    }
    const auto interval = 1.0 / rate;
    const auto& timeline = snapshot->timeline;
    auto seconds = timeline.secondsAt(beat);
    std::array<std::pair<std::size_t,std::size_t>,kMaxRealtimeTracks> windows{};
    // A wrap is two small windows, never the entire loop for every sample.
    const auto schedule=[&](int remaining) {
        const auto end=timeline.beatAtSeconds(seconds+remaining*interval);
        for (std::size_t i=0;i<configuredTrackCount;++i) {
            const auto& part=snapshot->tracks[i];
            windows[i]=reidom::audio::noteWindow(part.notes,part.noteEndPrefix,beat,end);
        }
    };
    schedule(numSamples);
    const auto bufferStartSeconds = juce::Time::getMillisecondCounterHiRes() * 0.001;
    for (int sample = 0; sample < numSamples; ++sample) {
        const auto playbackEnd = snapshot->loop ? snapshot->loopEndBeat : std::max(snapshot->endBeat,snapshot->releaseEndBeat);
        if (playing_.load() && beat >= playbackEnd && (snapshot->loop || !recording_.load())) {
            if (snapshot->loop) {
                beat = snapshot->loopStartBeat;
                seconds = timeline.secondsAt(beat);
                schedule(numSamples-sample);
                for (const auto& instrument : instruments)
                    if (instrument) instrument->retrigger();
            } else {
                playing_.store(false);
                recording_.store(false);
            }
        }

        audio::MixFrame frame;
        double left = 0.0;
        double right = 0.0;
        const auto nowSeconds = bufferStartSeconds + static_cast<double>(sample) / rate;
        for (std::size_t trackIndex = 0; trackIndex < configuredTrackCount; ++trackIndex) {
            const auto& track = snapshot->tracks[trackIndex];
            auto* instrument=instruments[trackIndex];
            const auto wantsInstrument = track.vst3Instrument.id.isNotEmpty() && !track.vst3Instrument.bypass;
            float trackLeft = 0.0f;
            float trackRight = 0.0f;
            if (!track.audible) {
                if (instrument) instrument->tick(trackLeft,trackRight,beat,timeline.tempoAt(beat),false,seconds,playing_.load());
                continue;
            }
            if (wantsInstrument) {
                if (instrument) {
                    if (playing_.load()) {
                        instrument->automate(track.automation,beat);
                        const auto [first,last] = windows[trackIndex];
                        for (auto index=first;index<last;++index) {
                            const auto& note=track.notes[index];
                            if (beat>=note.startBeat && beat<note.endBeat)
                                instrument->note(note.channel,note.pitch,note.velocity,index+1);
                        }
                    } else instrument->automate(track.automation,-1.);
                    if (liveNotes) for (const auto& note:*liveNotes)
                        if (!note.released && note.trackId==track.id)
                            instrument->note(note.channel,note.pitch,note.velocity,
                                (uint64_t{1}<<62) | static_cast<uint64_t>(note.startedSeconds*1000000.0));
                    if (previewActive && preview->trackId==track.id && nowSeconds>=preview->started)
                        instrument->note(1,preview->pitch,preview->velocity,
                            (uint64_t{1}<<61) | static_cast<uint64_t>(preview->started*1000000.0));
                    instrument->tick(trackLeft,trackRight,beat,timeline.tempoAt(beat),true,seconds,playing_.load());
                    const auto gain=track.volume*reidom::audio::gainAt(track.gainPoints,beat);
                    trackLeft *= static_cast<float>(gain*std::sqrt(1.0-track.pan));
                    trackRight *= static_cast<float>(gain*std::sqrt(1.0+track.pan));
                }
            } else {
            if (playing_.load()) {
                const auto [first,last] = windows[trackIndex];
                for (auto index=first;index<last;++index) {
                    const auto& note=track.notes[index];
                    if (beat < note.startBeat || beat >= note.audibleEndBeat)
                        continue;
                    const auto value = reidom::audio::noteSample(track, note, beat, seconds, oscillator);
                    trackLeft += static_cast<float>(
                        value.left * std::sqrt((1.0 - note.pan) * 0.5));
                    trackRight += static_cast<float>(
                        value.right * std::sqrt((1.0 + note.pan) * 0.5));
                }
                if (!track.gainPoints.empty() && (trackLeft != 0.0f || trackRight != 0.0f)) {
                    const auto gain = static_cast<float>(reidom::audio::gainAt(track.gainPoints, beat));
                    trackLeft *= gain;
                    trackRight *= gain;
                }
            }
            if (liveActive) {
                for (const auto& note : *liveNotes) {
                    if (note.trackId != track.id || (note.released && (!track.soundFont.bank || note.silentAt<=nowSeconds)))
                        continue;
                    const auto elapsed = std::max(0.0, nowSeconds - note.startedSeconds);
                    const auto& sampler = reidom::audio::voiceSample(track.sampler,track.drumSamples,note.pitch);
                    const auto source = track.soundFont.bank
                        ? reidom::audio::soundFontVoice(track.soundFont,note.pitch,note.velocity,elapsed,
                            note.released ? note.released-note.startedSeconds : elapsed+1.0,elapsed,note.legato,note.layer)
                        : sampler.source
                        ? reidom::audio::sampleVoice(sampler,note.pitch,elapsed,elapsed+1.0,elapsed)
                        : oscillator(note.voice,note.pitch,elapsed,elapsed+1.0);
                    const auto value = source * note.gain * 0.14;
                    trackLeft += static_cast<float>(
                        value.left * std::sqrt((1.0 - note.pan) * 0.5));
                    trackRight += static_cast<float>(
                        value.right * std::sqrt((1.0 + note.pan) * 0.5));
                }
            }
            if (previewActive && preview->trackId == track.id) {
                const auto elapsed = nowSeconds - preview->started;
                if (elapsed >= 0 && elapsed < preview->duration) {
                    const auto& sampler = reidom::audio::voiceSample(track.sampler,track.drumSamples,preview->pitch);
                    const auto source = track.soundFont.bank
                        ? reidom::audio::soundFontVoice(track.soundFont,preview->pitch,preview->velocity,elapsed,preview->duration,elapsed)
                        : sampler.source
                        ? reidom::audio::sampleVoice(sampler,preview->pitch,elapsed,preview->duration,elapsed)
                        : oscillator(preview->voice,preview->pitch,elapsed,preview->duration);
                    const auto value = source * preview->gain * 0.16;
                    trackLeft += static_cast<float>(value.left * std::sqrt((1.0-preview->pan)*0.5));
                    trackRight += static_cast<float>(value.right * std::sqrt((1.0+preview->pan)*0.5));
                }
            }
            }
            if (trackIndex < trackEffectProcessors_.size())
                trackEffectProcessors_[trackIndex].processSample(trackLeft, trackRight);
            if (inserts[trackIndex]) inserts[trackIndex]->tick(trackLeft,trackRight,beat,timeline.tempoAt(beat),
                !track.vst3.bypass,seconds,playing_.load());
            insertDelays_[trackIndex].tick(trackLeft,trackRight,maximumLatency-trackLatency[trackIndex]);
            if (trackIndex < peaks.size()) peaks[trackIndex] = std::max(peaks[trackIndex],std::max(std::abs(trackLeft),std::abs(trackRight)));
            frame.add(trackLeft,trackRight,track.routing,snapshot->bus);
        }

        mixBus_.sum(frame,snapshot->bus,left,right);
        // Picker previews have no track. They use the same synth but do not enter
        // project routing or offline export.
        if (previewActive && preview->trackId.isEmpty()) {
            const auto elapsed = nowSeconds - preview->started;
            if (elapsed >= 0 && elapsed < preview->duration) {
                const auto value = (preview->soundFont.bank ?
                    reidom::audio::soundFontVoice(preview->soundFont,preview->pitch,preview->velocity,elapsed,preview->duration,elapsed) :
                    oscillator(preview->voice, preview->pitch, elapsed, preview->duration)) * preview->gain;
                left += value.left;
                right += value.right;
            }
        }
        float clickL=0,clickR=0;
        if (playing_.load() && snapshot->metronome && (beat<snapshot->endBeat || recording_.load())) {
            const auto meter = timeline.meterAt(beat);
            const auto clickSeconds = seconds - timeline.secondsAt(meter.pulseBeat);
            if (clickSeconds < 0.035) {
                const auto accent = meter.pulseBeat == meter.barStart;
                const auto click = std::sin(
                    juce::MathConstants<double>::twoPi *
                    (accent ? 1320.0 : 990.0) * clickSeconds) *
                    std::exp(-clickSeconds * 80.0) * 0.12;
                clickL=clickR=static_cast<float>(click);
            }
        }
        clickDelay_.tick(clickL,clickR,maximumLatency);
        left+=clickL; right+=clickR;
        left *= snapshot->masterGain; right *= snapshot->masterGain;
        masterPeak = std::max(masterPeak,static_cast<float>(std::max(std::abs(left),std::abs(right))));
        left+=outputs[0][sample];
        right+=numOutputs>1 ? outputs[1][sample] : 0.f;
        mixBus_.process(left,right,limiterActive_);
        loudness_.push(left,right,false,outputDetector_.push(left,right));
        outputs[0][sample]=static_cast<float>(numOutputs>1?left:.5*(left+right));
        if(numOutputs>1) outputs[1][sample]=static_cast<float>(right);
        if (playing_.load()) {
            seconds += interval;
            beat = timeline.beatAtSeconds(seconds);
        }
    }
    playheadBeats_.compare_exchange_strong(initialBeat,beat);
    for (std::size_t i=0;i<peaks.size();++i) trackPeaks_[i].store(peaks[i]);
    masterPeak_.store(masterPeak);
    truePeak_.store(static_cast<float>(loudness_.heldPeak()));
    momentary_.store(static_cast<float>(loudness_.momentary()));
    meterGeneration_.store(snapshot->generation);
}


void ReidomEngine::audioDeviceAboutToStart(juce::AudioIODevice* device) {
    const auto rate = device != nullptr ? device->getCurrentSampleRate() : 44100.0;
    sampleRate_.store(rate);
    callbackLoad_.reset();
    mixBus_.prepare(rate);
    loudness_=audio::Loudness(rate);
    outputDetector_.reset();
    for (auto& processor : trackEffectProcessors_)
        processor.prepare(rate);
    effectsResetRequested_.store(false);
}

void ReidomEngine::audioDeviceStopped() {
    // The JUCE callback cannot take the project mutex or touch undo history.
    if (plannedOutputSwitch_.load()) {
        previewNote_.store(nullptr);
        masterPeak_.store(0.0f); truePeak_.store(0); momentary_.store(-160);
        for (auto& peak : trackPeaks_) peak.store(0.0f);
        return;
    }
    audioInterrupted_.store(true);
    recording_.store(false);
    playing_.store(false);
    previewNote_.store(nullptr);
    masterPeak_.store(0.0f); truePeak_.store(0); momentary_.store(-160);
    for (auto& peak : trackPeaks_) peak.store(0.0f);
}

void ReidomEngine::reconcileAudioInterruption() {
    if (!audioInterrupted_.exchange(false)) return;
    ++audioInterruptionCount_;
    const auto id = newId("device-stop");
    applyCommand(object({
        {"schema", "reidom-command/v2"}, {"project_id", project_.id},
        {"base_revision", project_.revision}, {"source", "device"},
        {"command_id", id}, {"idempotency_key", id},
        {"type", "transport.panic"}, {"payload", object({})},
        {"reason", "Audio device stopped"},
    }));
}

}  // namespace reidom::engine
