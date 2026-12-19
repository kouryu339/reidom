#include "../core/ReidomEngine.h"
#include "../core/NoteEditBounds.h"

#include <algorithm>
#include <cmath>
#include <iterator>

namespace reidom::engine {

void ReidomEngine::drainRecordedNotes() {
    std::vector<PendingMidiNote> pending;
    {
        std::scoped_lock lock(midiMutex_);
        pending.swap(pendingMidiNotes_);
    }
    if (pending.empty()) return;
    std::size_t count = 0;
    for (const auto& clip : project_.clips) count += clip.notes.size();
    for (const auto& captured : pending) {
        if (count >= kProjectNoteLimit || findTrack(captured.trackId) == nullptr) {
            ++droppedMidiNotes_;
            continue;
        }
        auto found = std::find_if(project_.clips.begin(), project_.clips.end(), [&](const Clip& clip) {
            return clip.trackId == captured.trackId && captured.startBeat >= clip.start &&
                captured.startBeat < clip.start + clip.duration;
        });
        if (found == project_.clips.end()) {
            if (project_.clips.size() >= 2048) { ++droppedMidiNotes_; continue; }
            Clip clip;
            clip.id = newId("clip");
            clip.trackId = captured.trackId;
            clip.name = "Recorded MIDI";
            const auto snapshot = audioSnapshot_.load();
            const auto meter = snapshot ? snapshot->timeline.meterAt(captured.startBeat) :
                TimelineMap{}.meterAt(captured.startBeat);
            const auto barLength = meter.barLength;
            clip.start = meter.barStart;
            auto end = meter.barStart + barLength;
            for (const auto& other : project_.clips) {
                if (other.trackId != captured.trackId) continue;
                if (other.start + other.duration <= captured.startBeat)
                    clip.start = std::max(clip.start, other.start + other.duration);
                if (other.start > captured.startBeat) end = std::min(end, other.start);
            }
            clip.duration = end - clip.start;
            project_.clips.push_back(std::move(clip));
            found = std::prev(project_.clips.end());
        }
        found->duration = std::max(found->duration, captured.startBeat + captured.durationBeats - found->start);
        found->notes.push_back({newId("note"), captured.pitch, captured.startBeat,
            captured.durationBeats, captured.velocity, captured.channel});
        ++count;
        recordedInTake_ = true;
    }
}

void ReidomEngine::queueRecordedNote(const ActiveMidiNote& active, double endBeat, double loopLength) {
    if (pendingMidiNotes_.size() >= kProjectNoteLimit) { ++droppedMidiNotes_; return; }
    auto duration = endBeat - active.startBeat;
    if (duration < 0.0) duration += loopLength;
    pendingMidiNotes_.push_back({active.trackId, active.pitch, active.velocity, active.startBeat,
        std::max(kMinimumNoteBeats, duration), active.channel});
}

void ReidomEngine::finishActiveMidiNotesLocked(double endBeat) {
    const auto snapshot = audioSnapshot_.load();
    const auto loopLength = snapshot && snapshot->loop ? snapshot->loopEndBeat - snapshot->loopStartBeat : 0.0;
    for (const auto& active : activeMidiNotes_) queueRecordedNote(active, endBeat, loopLength);
    activeMidiNotes_.clear();
    liveMidiNotes_.store(std::make_shared<const std::vector<LiveMidiNote>>());
}

void ReidomEngine::handleIncomingMidiMessage(juce::MidiInput* input, const juce::MidiMessage& message) {
    const bool allOff = message.isAllNotesOff() || message.isAllSoundOff();
    if (!message.isNoteOnOrOff() && !allOff) return;
    const auto source = reinterpret_cast<std::uintptr_t>(input);
    const auto pitch = allOff ? -1 : message.getNoteNumber();
    const auto channel = message.getChannel();
    std::scoped_lock lock(midiMutex_);
    if (audioInterrupted_.load()) return;
    const auto now = juce::Time::getMillisecondCounterHiRes();
    if (practiceLease_.load()>now) {
        auto current=practiceHeld_.load();
        auto keys=current ? *current : std::vector<PracticeKey>{};
        const auto push=[&](PracticeKey event) {
            if (practiceEvents_.size()<1024) practiceEvents_.push_back(event);
            else practiceOverflow_=true;
        };
        auto mix=practiceMix_.load();
        for(auto& key:keys) {
            if(key.released || key.source!=source || key.channel!=channel || (!allOff && key.pitch!=pitch)) continue;
            auto off=key;
            off.velocity=0; off.time=now;
            push(off);
            key.released=now*.001;
            key.silentAt=key.released+(mix && !mix->plugin ? audio::soundFontRelease(
                mix->font,key.pitch,key.velocity,key.legato,key.layer,key.released-key.time*.001):0);
        }
        std::erase_if(keys,[&](const PracticeKey& key) {
            return key.released && (key.silentAt<=now*.001 || (allOff && key.source==source && key.channel==channel));
        });
        if(message.isNoteOn() && keys.size()>=64) {
            auto tail=std::ranges::find_if(keys,[](auto& k){return k.released>0;});
            if(tail!=keys.end()) keys.erase(tail);
        }
        if (message.isNoteOn() && keys.size()<64) {
            const bool legato=std::ranges::any_of(keys,[&](auto& k){return !k.released && k.channel==channel;});
            keys.push_back({source,channel,pitch,message.getVelocity(),now,++practiceKeyId_,legato});
            keys.back().layer.sequence=practiceSequence_[channel-1][pitch]++;
            if(mix && mix->font.bank && !mix->plugin) {
                auto& hit=keys.back();
                audio::soundFontRelease(mix->font,pitch,hit.velocity,legato,hit.layer,0.);
                if(hit.layer.chokeGroup)
                    for(auto& k:keys) if(k.channel==channel) k.layer.chokeBy(hit.layer,(now-k.time)*.001);
            }
            push(keys.back());
        }
        practiceHeld_.store(std::make_shared<const std::vector<PracticeKey>>(std::move(keys)));
        practiceRelease_.store(now*.001+.6);
        return;
    }
    const auto snapshot = audioSnapshot_.load();
    if (!snapshot) return;
    const auto nowBeat = playheadBeats_.load();
    const auto loopLength = snapshot->loop ? snapshot->loopEndBeat - snapshot->loopStartBeat : 0.0;
    const auto matches = [&](const auto& note) {
        return note.source == source && note.channel == channel && (allOff || note.pitch == pitch);
    };
    auto live = liveMidiNotes_.load();
    auto updated = live ? *live : std::vector<LiveMidiNote>{};
    for(auto& key:updated) {
        if(key.released || !matches(key)) continue;
        key.released=key.silentAt=now*.001;
        for(const auto& track:snapshot->tracks)
            if(track.id==key.trackId && !track.instrument)
                key.silentAt+=audio::soundFontRelease(track.soundFont,key.pitch,key.velocity,key.legato,key.layer,
                                                     key.released-key.startedSeconds);
    }
    std::erase_if(updated,[&](const auto& k){return k.released && (k.silentAt<=now*.001 || (allOff && matches(k)));});
    std::erase_if(activeMidiNotes_, [&](const auto& note) {
        if (!matches(note)) return false;
        queueRecordedNote(note, nowBeat, loopLength);
        return true;
    });
    if (message.isNoteOn()) {
        const auto receive = [&](const AudioSnapshot::RecordTarget& target, bool capture) {
            if (target.monitor && updated.size() < 4096) {
                const bool legato=std::ranges::any_of(updated,[&](auto& k){
                    return !k.released && k.channel==channel && k.trackId==target.trackId;
                });
                updated.push_back({target.trackId, channel, pitch, target.gain * message.getFloatVelocity(),
                    target.pan, juce::Time::getMillisecondCounterHiRes() * 0.001, target.voice, source,
                    std::clamp(static_cast<int>(message.getVelocity()),1,127),legato});
                updated.back().layer.sequence=liveSequence_[channel-1][pitch]++;
                auto& hit=updated.back();
                for(const auto& track:snapshot->tracks) if(track.id==target.trackId && track.soundFont.bank && !track.instrument) {
                    audio::soundFontRelease(track.soundFont,pitch,hit.velocity,legato,hit.layer,0.);
                    if(hit.layer.chokeGroup)
                        for(auto& k:updated) if(k.channel==channel && k.trackId==target.trackId)
                            k.layer.chokeBy(hit.layer,hit.startedSeconds-k.startedSeconds);
                    break;
                }
            }
            if (capture) {
                if (activeMidiNotes_.size() >= 4096 || pendingMidiNotes_.size() >= kProjectNoteLimit) {
                    ++droppedMidiNotes_;
                    return;
                }
                activeMidiNotes_.push_back({target.trackId, channel, pitch,
                    std::clamp(static_cast<int>(message.getVelocity()), 1, 127), nowBeat, source});
            }
        };
        if (recordingTarget_) receive(*recordingTarget_, recording_.load());
        else for (const auto& target : snapshot->recordTargets) receive(target, false);
    }
    liveMidiNotes_.store(std::make_shared<const std::vector<LiveMidiNote>>(std::move(updated)));
}

}  // namespace reidom::engine
