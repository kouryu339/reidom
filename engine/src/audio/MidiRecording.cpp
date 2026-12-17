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
        std::erase_if(keys,[&](PracticeKey key) {
            if (key.source!=source || key.channel!=channel || (!allOff && key.pitch!=pitch)) return false;
            key.velocity=0; key.time=now;
            push(key);
            return true;
        });
        if (message.isNoteOn() && keys.size()<64) {
            keys.push_back({source,channel,pitch,message.getVelocity(),now,++practiceKeyId_});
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
    std::erase_if(updated, matches);
    std::erase_if(activeMidiNotes_, [&](const auto& note) {
        if (!matches(note)) return false;
        queueRecordedNote(note, nowBeat, loopLength);
        return true;
    });
    if (message.isNoteOn()) {
        const auto receive = [&](const AudioSnapshot::RecordTarget& target, bool capture) {
            if (target.monitor && updated.size() < 4096)
                updated.push_back({target.trackId, channel, pitch, target.gain * message.getFloatVelocity(),
                    target.pan, juce::Time::getMillisecondCounterHiRes() * 0.001, target.voice, source,
                    std::clamp(static_cast<int>(message.getVelocity()),1,127)});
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
