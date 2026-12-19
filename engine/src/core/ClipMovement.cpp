#include "ReidomEngine.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <map>
#include <set>

namespace reidom::engine {

std::optional<juce::String> ReidomEngine::moveClips(
    const juce::var& payload, const std::vector<juce::String>& ids) {
    const auto distance = doubleProperty(payload, "delta_beats");
    if (!std::isfinite(distance)) return "Clip movement must be finite";
    const std::set<juce::String> requested(ids.begin(), ids.end());
    std::vector<Clip*> clips;
    clips.reserve(requested.size());
    for (auto& clip : project_.clips)
        if (requested.contains(clip.id)) clips.push_back(&clip);
    if (clips.size() != requested.size() || clips.empty()) return "One or more clips no longer exist";

    const auto target = stringProperty(payload, "target_track_id");
    std::vector<juce::String> lanes;
    if (target.isNotEmpty()) {
        const auto suppliedAnchor = stringProperty(payload, "anchor_clip_id");
        const auto anchorId = suppliedAnchor.isEmpty() && clips.size() == 1 ? clips.front()->id : suppliedAnchor;
        const auto anchor = std::ranges::find_if(clips, [&](const auto* clip) { return clip->id == anchorId; });
        if (anchor == clips.end()) return "Track movement requires an anchor in the selected clips";
        std::map<juce::String, int> indices;
        const auto trackCount = static_cast<int>(project_.tracks.size());
        for (int i = 0; i < trackCount; ++i) indices.emplace(project_.tracks[i].id, i);
        const auto sourceIndex = indices.find((*anchor)->trackId);
        const auto targetIndex = indices.find(target);
        if (targetIndex == indices.end() || sourceIndex == indices.end()) return "Target or source track no longer exists";
        const auto shift = targetIndex->second - sourceIndex->second;
        for (const auto* clip : clips) {
            const auto lane = indices.find(clip->trackId);
            if (lane == indices.end() || lane->second + shift < 0 || lane->second + shift >= trackCount)
                return "The selected clips do not fit on those tracks";
            lanes.push_back(project_.tracks[lane->second + shift].id);
        }
    }

    auto earliest = std::numeric_limits<double>::infinity();
    auto latest = 0.0;
    for (const auto* clip : clips) {
        earliest = std::min(earliest, clip->start);
        latest = std::max(latest, clip->start + clip->duration);
        for (const auto& note : clip->notes) {
            earliest = std::min(earliest, note.start);
            latest = std::max(latest, note.start + note.duration);
        }
    }
    const auto movement = std::max(-earliest, distance);
    if (!std::isfinite(latest + movement)) return "The resulting clip time is out of range";
    for (std::size_t i = 0; i < clips.size(); ++i) {
        auto& clip = *clips[i];
        clip.start += movement;
        for (auto& note : clip.notes) note.start += movement;
        if (!lanes.empty()) clip.trackId = lanes[i];
    }
    if (target.isNotEmpty()) project_.selectedTrackIds = {target};
    project_.selectedClipIds.assign(ids.begin(), ids.end());
    project_.selectedNoteIds.clear();
    return std::nullopt;
}

std::optional<juce::String> ReidomEngine::insertTrackTime(const juce::var& payload) {
    auto* track = findTrack(stringProperty(payload, "track_id"));
    const auto beat = doubleProperty(payload, "at_beats", -1);
    const auto duration = doubleProperty(payload, "duration_beats", -1);
    if (!track || !std::isfinite(beat) || !std::isfinite(duration) ||
        beat < 0 || beat > 100000 || duration < 0.03125 || duration > 1024)
        return "Insert time requires a valid track, position and length";
    std::vector<Clip*> toMove;
    for (auto& clip : project_.clips) {
        if (clip.trackId != track->id) continue;
        if (clip.start < beat && clip.start + clip.duration > beat)
            return "Split the clip first or select a point between clips";
        if (clip.start >= beat) toMove.push_back(&clip);
    }
    auto shiftedEvents = track->midiEvents.clone();
    auto fades = track->gainFades;
    auto points = track->gainPoints;
    const bool movedPoint = !points.empty() && points.back().beat >= beat;
    if (movedPoint)
        if (auto failure = reidom::audio::insertGainPointTime(points, beat, duration)) return failure;
    auto voices=track->voices;
    bool movedCurve=false;
    for(auto& line:voices.curves) {
        for(auto* lane:{&line.expression,&line.dynamics}) {
            if(lane->empty() || lane->back().beat<beat) continue;
            if(auto failure=audio::insertGainPointTime(*lane,beat,duration)) return failure;
            movedCurve=true;
        }
    }
    bool movedFade = false;
    for (auto& fade : fades) {
        if (fade.start < beat && fade.end > beat) return "Insert time cannot cut through a track fade";
        if (fade.start < beat) continue;
        if (fade.end + duration > 100000) return "Shifted fade is out of range";
        fade.start += duration;
        fade.end += duration;
        movedFade = true;
    }
    bool movedEvent = false;
    if (auto* events = shiftedEvents.getArray()) {
        for (auto& event : *events) {
            const auto position = doubleProperty(event, "start_beats", -1);
            if (position >= beat && event.isObject()) {
                if (position + duration > 100000) return "Shifted MIDI event is out of range";
                event.getDynamicObject()->setProperty("start_beats", position + duration);
                movedEvent = true;
            }
        }
    }
    if (toMove.empty() && !movedEvent && !movedFade && !movedPoint && !movedCurve) return "No material follows the insertion point";
    for (auto* clip : toMove) {
        clip->start += duration;
        for (auto& note : clip->notes) note.start += duration;
    }
    if (movedEvent) track->midiEvents = std::move(shiftedEvents);
    if (movedFade) track->gainFades = std::move(fades);
    if(movedCurve) track->voices=std::move(voices);
    if (movedPoint) track->gainPoints = std::move(points);
    project_.selectedTrackIds = {track->id};
    project_.selectedNoteIds.clear();
    project_.selectedClipIds.clear();
    for (const auto* clip : toMove) project_.selectedClipIds.push_back(clip->id);
    return std::nullopt;
}

}  // namespace reidom::engine
