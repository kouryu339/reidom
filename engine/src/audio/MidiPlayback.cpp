#include "MidiPlayback.h"
#include "../core/EngineTypes.h"

#include <algorithm>
#include <cmath>
#include <iterator>
#include <limits>

namespace reidom::audio {
namespace {
auto after(const std::vector<MidiPoint>& points, double beat) {
    return std::upper_bound(points.begin(), points.end(), beat,
        [](double position, const MidiPoint& point) { return position < point.beat; });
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
        if (type == 0xd0 && decoded.getDataSize() == 2)
            channel.pressure.push_back({beat,bytes[1]/127.});
        else if (decoded.getDataSize() != 3 || bytes[2] > 127) continue;
        else if (type == 0xb0 && bytes[1] == 1)
            channel.modulation.push_back({beat,bytes[2]/127.});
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
    std::array<engine::RenderNote*,16> previous{};
    std::array<bool,16> chord{};
    for (auto& note : track.notes) {
        const auto ch = std::clamp(note.channel-1,0,15);
        auto* prev = previous[ch];
        const bool simultaneous = prev && prev->startBeat == note.startBeat;
        if (const auto& p = note.performance) {
            note.endBeat = std::min(note.clipEndBeat, note.startBeat +
                (note.endBeat-note.startBeat)*p->gate + p->sustain);
            track.hasMidi = true;
        }
        if (prev && !simultaneous && !chord[ch] && prev->sourceClip == note.sourceClip &&
            note.voice != engine::BuiltinVoice::drums && std::abs(note.startBeat-prev->endBeat) <= .25) {
            const auto start = timeline.secondsAt(note.startBeat);
            const auto overlap = connectNotes(prev->performance,prev->gesture,prev->pitch,
                note.performance,note.gesture,note.pitch,timeline.secondsAt(note.endBeat)-start);
            if (overlap > 0) prev->endBeat = timeline.beatAtSeconds(start+overlap);
        }
        previous[ch] = &note;
        chord[ch] = simultaneous;
    }
    // A release tail or sustain pedal is not a held key. Evaluate all notes
    // starting together against the previous group, never against each other.
    std::array<double,16> heldUntil{};
    for(size_t i=0;i<track.notes.size();) {
        const double onset=track.notes[i].startBeat;
        auto end=i;
        while(end<track.notes.size() && track.notes[end].startBeat==onset) {
            auto& note=track.notes[end++];
            auto ch=static_cast<size_t>(std::clamp(note.channel-1,0,15));
            note.legatoTrigger=heldUntil[ch]>onset+1e-9;
            if(!track.instrument)
                note.releaseSeconds=soundFontRelease(track.soundFont,note.pitch,note.velocity,note.legatoTrigger);
        }
        while(i<end) {
            const auto& note=track.notes[i++];
            auto& until=heldUntil[static_cast<size_t>(std::clamp(note.channel-1,0,15))];
            until=std::max(until,note.endBeat);
        }
    }
    const auto timeNote=[&](engine::RenderNote& note) {
        note.startSeconds=timeline.secondsAt(note.startBeat);
        note.endSeconds=timeline.secondsAt(note.endBeat);
        note.audibleEndBeat=note.releaseSeconds>0
            ? timeline.beatAtSeconds(note.endSeconds+note.releaseSeconds) : note.endBeat;
    };
    if (!track.hasMidi) {
        for (auto& note : track.notes) {
            timeNote(note);
        }
        return;
    }
    for (auto& lane : track.midi) {
        sortPoints(lane.expression);
        sortPoints(lane.pressure);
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
        if (it->voice != engine::BuiltinVoice::drums && valueAt(lane.pedal, it->endBeat, 0) > 0.5) {
            const auto up = std::upper_bound(lane.pedalUp.begin(), lane.pedalUp.end(), it->endBeat);
            const auto release = up == lane.pedalUp.end() ? it->clipEndBeat : *up;
            it->endBeat = std::max(it->endBeat, std::min({it->clipEndBeat, release, next}));
        }
        timeNote(*it);
        it->phaseIntegral = pitchIntegral(lane.pitch, it->startSeconds);
        next = it->startBeat;
    }
}

double noteSample(const engine::RenderTrack& track, const engine::RenderNote& note, double beat,
                  double seconds, Oscillator oscillator) noexcept {
    const auto elapsed = std::max(0.0,seconds - note.startSeconds);
    const auto length = note.endSeconds - note.startSeconds;
    auto gain = note.gain * gainAt(track.gainFades, beat);
    const auto& sampler = voiceSample(track.sampler,track.drumSamples,note.pitch);
    const auto tone = [&](double phaseTime) {
        if (track.soundFont.bank)
            return soundFontVoice(track.soundFont,note.pitch,note.velocity,elapsed,length,phaseTime,note.legatoTrigger);
        return sampler.source ? sampleVoice(sampler,note.pitch,elapsed,length,phaseTime)
                                    : oscillator(note.voice,note.pitch,elapsed,length,phaseTime);
    };
    if (!track.hasMidi)
        return tone(elapsed) * gain * 0.16;
    const auto& channel = track.midi[static_cast<std::size_t>(std::clamp(note.channel - 1, 0, 15))];
    const auto expression = valueAt(channel.expression, beat, 1.0);
    gain *= 1 + .25*valueAt(channel.pressure,beat,0);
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
