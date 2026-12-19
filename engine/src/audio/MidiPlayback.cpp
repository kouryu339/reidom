#include "MidiPlayback.h"
#include "../core/EngineTypes.h"

#include <algorithm>
#include <cmath>
#include <iterator>
#include <limits>
#include <map>

namespace reidom::audio {
namespace {
auto after(const std::vector<MidiPoint>& points, double beat) {
    return std::upper_bound(points.begin(), points.end(), beat,
        [](double position, const MidiPoint& point) { return position < point.beat; });
}

// Gain and layer changes on held notes must not jump. Compile each event's
// starting level once, including interrupted ramps. Stateless lookup permits
// seeking, loops and offline rendering from the middle of a ramp.
constexpr double rampSeconds=.005;
double rampAt(const MidiPoint& point,double seconds) {
    return std::lerp(point.integral,point.value,std::clamp((seconds-point.beat)/rampSeconds,0.,1.));
}
double levelAt(const std::vector<MidiPoint>& lane,double seconds,double initial) {
    if(lane.empty()) return initial;
    const auto end=after(lane,seconds);
    return end==lane.begin()?initial:rampAt(*std::prev(end),seconds);
}

double valueAt(const std::vector<MidiPoint>& points, double beat, double initial) {
    const auto rim = after(points, beat);
    return rim == points.begin() ? initial : std::prev(rim)->value;
}

double pitchIntegral(const std::vector<MidiPoint>& points, double beat) {
    const auto rim = after(points, beat);
    if (rim == points.begin()) return beat;
    const auto& point = *std::prev(rim);
    return point.integral + (beat - point.beat) * point.value;
}

void sortPoints(std::vector<MidiPoint>& points) {
    std::stable_sort(points.begin(), points.end(), [](const auto& a, const auto& b) { return a.beat < b.beat; });
}
}  // namespace

void readMidiPlayback(engine::RenderTrack& track, const juce::var& events) {
    const auto* items = events.getArray();
    if (items == nullptr) return;
    for (const auto& event : *items) {
        const auto beat = engine::doubleProperty(event, "start_beats", -1);
        const auto encoded = engine::stringProperty(event, "data_base64");
        if (!std::isfinite(beat) || beat < 0 || encoded.length() != 4) continue;
        juce::MemoryOutputStream decoded;
        if (!juce::Base64::convertFromBase64(decoded, encoded) || decoded.getDataSize() < 2) continue;
        const auto* bytes = static_cast<const unsigned char*>(decoded.getData());
        const auto type = bytes[0] & 0xf0;
        if (bytes[1] > 127) continue;
        auto& channel = track.midi[bytes[0] & 0x0f];
        const int ch=bytes[0]&15;
        if(type==0xd0 && decoded.getDataSize()==2) track.automation.add(ch,vst3::pressure,beat,bytes[1]);
        if(decoded.getDataSize()==3 && bytes[2]<128) {
            if(type==0xe0) track.automation.add(ch,vst3::bend,beat,bytes[1]+128*bytes[2]);
            if(type==0xb0) switch(bytes[1]) {
                case 1: track.automation.add(ch,vst3::mod,beat,bytes[2]); break;
                case 7: track.automation.add(ch,vst3::volume,beat,bytes[2]); break;
                case 11: track.automation.add(ch,vst3::expression,beat,bytes[2]); break;
                case 64: if(!track.voices.monophonic) track.automation.add(ch,vst3::pedal,beat,bytes[2]); break;
            }
        }
        if (type == 0xd0 && decoded.getDataSize() == 2)
            channel.pressure.push_back({beat,bytes[1]/127.});
        else if (decoded.getDataSize() != 3 || bytes[2] > 127) continue;
        else if (type == 0xb0 && bytes[1] == 1) {
            if(dynamicLayers(track.soundFont)) channel.dynamics.push_back({beat,bytes[2]/127.});
            else channel.modulation.push_back({beat,bytes[2]/127.});
        }
        else if(type==0xb0 && bytes[1]==7) channel.volume.push_back({beat,bytes[2]/127.});
        else if (type == 0xb0 && bytes[1] == 64)
            channel.pedal.push_back({beat, bytes[2] >= 64 ? 1.0 : 0.0});
        else if (type == 0xb0 && bytes[1] == 11)
            channel.expression.push_back({beat, bytes[2] / 127.0});
        else if (type == 0xe0) {
            const auto bend = (bytes[1] | (bytes[2] << 7)) - 8192;
            const auto fraction = bend / (bend >= 0 ? 8191.0 : 8192.0);
            channel.pitch.push_back({beat, std::pow(2.0, fraction * (2.0 / 12.0))});
        } else continue;
        track.hasMidi = true;
    }
}

void prepareMidiNotes(engine::RenderTrack& track, const engine::TimelineMap& timeline) {
    // Collapse only the sorted playback snapshot. Project notes remain editable.
    auto& notes=track.notes;
    if(track.voices.monophonic) {
        size_t count=0;
        for(size_t i=0;i<notes.size();++i) {
            if(count && notes[count-1].startBeat==notes[i].startBeat) {
                if(notes[i].pitch>notes[count-1].pitch) notes[count-1]=std::move(notes[i]);
            } else {
                if(count!=i) notes[count]=std::move(notes[i]);
                ++count;
            }
        }
        notes.resize(count);
    }
    std::array<std::array<unsigned,128>,16> repeats{};
    track.dynamicLayers=dynamicLayers(track.soundFont);
    struct Line {
        engine::RenderNote* previous=nullptr;
        bool chord=false;
    };
    std::array<Line,16> anonymous{};
    std::map<std::pair<int,juce::String>,Line> voices;
    engine::RenderNote* lastSolo=nullptr;
    for (auto& note : track.notes) {
        const auto ch = std::clamp(note.channel-1,0,15);
        note.layer.sequence=repeats[ch][std::clamp(note.pitch,0,127)]++;
        if(note.layer.articulation>=0)
            track.automation.add(ch,vst3::keyswitch,note.startBeat,note.layer.articulation);
        const auto id=voiceId(note.performance);
        for(size_t i=0;i<track.voices.curves.size();++i)
            if(track.voices.curves[i].id==id) { note.curveIndex=static_cast<int>(i); break; }
        if(track.voices.monophonic) {
            if(lastSolo) lastSolo->endBeat=std::min(lastSolo->endBeat,note.startBeat);
            lastSolo=&note;
        }
        auto& line=id.isEmpty() ? anonymous[ch] : voices[{ch,id}];
        auto* prev = line.previous;
        if(track.voices.monophonic && prev && prev+1!=&note) prev=nullptr;
        const bool simultaneous = prev && prev->startBeat == note.startBeat;
        if (const auto& p = note.performance) {
            note.endBeat = std::min(note.clipEndBeat, note.startBeat +
                (note.endBeat-note.startBeat)*p->gate + p->sustain);
            if(p->rest>0) {
                const double start=timeline.secondsAt(note.startBeat);
                note.endBeat=timeline.beatAtSeconds(start+phraseLength(p,timeline.secondsAt(note.endBeat)-start));
            }
            track.hasMidi = true;
        }
        if (prev && !simultaneous && !line.chord && (id.isNotEmpty() || prev->sourceClip == note.sourceClip) &&
            note.voice != engine::BuiltinVoice::drums && std::abs(note.startBeat-prev->endBeat) <= .25) {
            const auto start = timeline.secondsAt(note.startBeat);
            const auto gap=start-timeline.secondsAt(prev->endBeat);
            if (mayJoin(prev->performance,note.performance,gap)) {
                const auto overlap = connectNotes(prev->performance,prev->gesture,prev->pitch,
                    note.performance,note.gesture,note.pitch,timeline.secondsAt(note.endBeat)-start,
                    start-timeline.secondsAt(prev->startBeat),track.transition);
                if (overlap > 0 && !(track.voices.monophonic && track.instrument)) prev->endBeat = timeline.beatAtSeconds(start+overlap);
                note.legatoTrigger=prev->pitch!=note.pitch && prev->endBeat>note.startBeat+1e-9;
            }
        }
        line.previous = &note;
        line.chord = simultaneous;
    }
    track.automation.prepare();
    // A release tail or sustain pedal is not a held key. Evaluate all notes
    // starting together against the previous group, never against each other.
    std::array<double,16> heldUntil{};
    for(size_t i=0;i<track.notes.size();) {
        const double onset=track.notes[i].startBeat;
        auto end=i;
        while(end<track.notes.size() && track.notes[end].startBeat==onset) {
            auto& note=track.notes[end++];
            auto ch=static_cast<size_t>(std::clamp(note.channel-1,0,15));
            if(voiceId(note.performance).isEmpty()) note.legatoTrigger=heldUntil[ch]>onset+1e-9;
        }
        while(i<end) {
            const auto& note=track.notes[i++];
            if(voiceId(note.performance).isNotEmpty()) continue;
            auto& until=heldUntil[static_cast<size_t>(std::clamp(note.channel-1,0,15))];
            until=std::max(until,note.endBeat);
        }
    }
    // Reverse traversal finds the next hat hit without scanning the arrangement in the callback.
    std::array<std::array<const engine::RenderNote*,128>,16> nextChoke{};
    const auto timeNote=[&](engine::RenderNote& note) {
        note.startSeconds=timeline.secondsAt(note.startBeat);
        note.endSeconds=timeline.secondsAt(note.endBeat);
        if(!track.instrument)
            note.releaseSeconds=soundFontRelease(track.soundFont,note.pitch,note.velocity,note.legatoTrigger,
                                                note.layer,note.endSeconds-note.startSeconds,&note.layerMask);
        note.audibleEndBeat=note.releaseSeconds>0
            ? timeline.beatAtSeconds(note.endSeconds+note.releaseSeconds) : note.endBeat;
        if(note.layer.chokeGroup) {
            auto& next=nextChoke[std::clamp(note.channel-1,0,15)][note.layer.chokeGroup];
            // Simultaneous hits share their next cutoff; they never mute each other.
            if(next && next->startBeat==note.startBeat) note.layer.chokeAt=next->layer.chokeAt;
            else if(next) note.layer.chokeBy(next->layer,next->startSeconds-note.startSeconds);
            if(note.layer.chokeAt>=0)
                note.audibleEndBeat=std::min(note.audibleEndBeat,timeline.beatAtSeconds(note.startSeconds+note.layer.chokeAt));
            next=&note;
        }
        if(track.voices.monophonic && &note!=&notes.back()) {
            const double next=(&note+1)->startBeat;
            const double limit=std::max(next,note.endBeat);
            if(note.audibleEndBeat>=limit) {
                note.audibleEndBeat=limit;
                note.cutoffSeconds=timeline.secondsAt(limit);
            }
        }
    };
    if (!track.hasMidi) {
        for(auto it=track.notes.rbegin();it!=track.notes.rend();++it) timeNote(*it);
        return;
    }
    for (auto& lane : track.midi) {
        const auto prepareLevels=[&](auto& points,double initial) {
            sortPoints(points);
            const MidiPoint* prior=nullptr;
            for(auto& point:points) {
                point.beat=timeline.secondsAt(point.beat);
                point.integral=point.beat==0 ? point.value : prior ? rampAt(*prior,point.beat) : initial;
                prior=&point;
            }
        };
        prepareLevels(lane.expression,1.);
        prepareLevels(lane.volume,1.);
        prepareLevels(lane.dynamics,0.);
        prepareLevels(lane.pressure,0.);
        sortPoints(lane.modulation);
        // Integrate the LFO over the entire channel to avoid clicks at CC1 changes.
        double previousCos = 1, modulation = 0, integral = 0;
        for (auto& point : lane.modulation) {
            point.beat = timeline.secondsAt(point.beat);
            const auto nextCos = std::cos(point.beat*juce::MathConstants<double>::pi*11);
            integral += modulation*(previousCos-nextCos);
            point.integral = integral;
            previousCos = nextCos;
            modulation = point.value;
        }
        sortPoints(lane.pitch);
        sortPoints(lane.pedal);
        double beat = 0, area = 0, multiplier = 1;
        for (auto& point : lane.pitch) {
            // Pitch-wheel phase is integrated over wall-clock time, not score beats.
            point.beat = timeline.secondsAt(point.beat);
            area += (point.beat - beat) * multiplier;
            point.integral = area;
            beat = point.beat;
            multiplier = point.value;
        }
        for (const auto& point : lane.pedal)
            if (point.value < 0.5) lane.pedalUp.push_back(point.beat);
    }
    std::array<std::array<double, 128>, 16> nextStart;
    for (auto& lane : nextStart) lane.fill(std::numeric_limits<double>::infinity());
    for (auto it = track.notes.rbegin(); it != track.notes.rend(); ++it) {
        const auto channel = static_cast<std::size_t>(std::clamp(it->channel - 1, 0, 15));
        const auto& lane = track.midi[channel];
        auto& next = nextStart[channel][static_cast<std::size_t>(std::clamp(it->pitch, 0, 127))];
        if (!track.voices.monophonic && !track.instrument && it->voice != engine::BuiltinVoice::drums && valueAt(lane.pedal, it->endBeat, 0) > 0.5) {
            const auto up = std::upper_bound(lane.pedalUp.begin(), lane.pedalUp.end(), it->endBeat);
            const auto release = up == lane.pedalUp.end() ? it->clipEndBeat : *up;
            it->endBeat = std::max(it->endBeat, std::min({it->clipEndBeat, release, next}));
        }
        timeNote(*it);
        it->phaseIntegral = pitchIntegral(lane.pitch, it->startSeconds);
        next = it->startBeat;
    }
}

Frame noteSample(const engine::RenderTrack& track, const engine::RenderNote& note, double beat,
                  double seconds, Oscillator oscillator) noexcept {
    const auto elapsed = std::max(0.0,seconds - note.startSeconds);
    const auto length = note.endSeconds - note.startSeconds;
    auto gain = note.gain * gainAt(track.gainFades, beat);
    if(note.cutoffSeconds>=0)
        gain*=std::clamp((note.cutoffSeconds-seconds)/std::min(.005,std::max(.00001,length*.25)),0.,1.);
    const auto* curve=note.curveIndex<0 ? nullptr : &track.voices.curves[static_cast<size_t>(note.curveIndex)];
    if(curve) gain*=gainAt(curve->expression,beat);
    const auto& sampler = voiceSample(track.sampler,track.drumSamples,note.pitch);
    const auto& lane=track.midi[static_cast<size_t>(std::clamp(note.channel-1,0,15))];
    auto layer=note.layer;
    if(track.dynamicLayers) {
        const auto level=curve && !curve->dynamics.empty() ? gainAt(curve->dynamics,beat) : levelAt(lane.dynamics,seconds,0.);
        layer.dynamics=dynamicsAt(note.performance,elapsed/std::max(.00001,length),level);
    }
    const auto tone = [&](double phaseTime)->Frame {
        if (track.soundFont.bank)
            return soundFontVoice(track.soundFont,note.pitch,note.velocity,elapsed,length,phaseTime,note.legatoTrigger,layer,note.layerMask);
        return sampler.source ? sampleVoice(sampler,note.pitch,elapsed,length,phaseTime)
                                    : oscillator(note.voice,note.pitch,elapsed,length,phaseTime);
    };
    if (!track.hasMidi)
        return tone(elapsed) * gain * 0.16;
    const auto& channel = track.midi[static_cast<std::size_t>(std::clamp(note.channel - 1, 0, 15))];
    const auto expression = levelAt(channel.expression,seconds,1.)*levelAt(channel.volume,seconds,1.);
    gain *= 1 + .25*levelAt(channel.pressure,seconds,0);
    auto phaseTime = channel.pitch.empty() || note.voice == engine::BuiltinVoice::drums
        ? elapsed : pitchIntegral(channel.pitch, seconds) - note.phaseIntegral;
    if (!channel.modulation.empty() && note.voice != engine::BuiltinVoice::drums) {
        constexpr auto omega = juce::MathConstants<double>::pi*11;
        const auto integralAt = [&](double time) {
            const auto end = after(channel.modulation,time);
            if (end == channel.modulation.begin()) return 0.;
            const auto& m = *std::prev(end);
            return m.integral + m.value*(std::cos(omega*m.beat)-std::cos(omega*time));
        };
        phaseTime += .0202*(integralAt(seconds)-integralAt(note.startSeconds))/omega;
    }
    if (note.performance)
        applyPerformance(*note.performance,note.gesture,elapsed,length,phaseTime,gain);
    return tone(phaseTime) * gain * expression * 0.16;
}

}  // namespace reidom::audio
