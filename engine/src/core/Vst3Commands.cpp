#include "ReidomEngine.h"
#include <algorithm>

namespace reidom::engine {
namespace {
constexpr std::size_t maxLive = 8;
}

std::shared_ptr<reidom::audio::Vst3Live> ReidomEngine::liveInsert(const Track& track, bool instrument) const {
    const auto& slot = instrument ? track.vst3Instrument : track.vst3;
    for (const auto& live : liveInserts_)
        if (live.project==project_.id && live.track==track.id && live.slot==slot.id && live.state==slot.state &&
            stringProperty(live.worker->grant(),"class_id")==slot.plugin &&
            boolProperty(live.worker->grant(),"instrument")==instrument)
            return live.worker;
    return {};
}

void ReidomEngine::reconcileVst3() {
    std::erase_if(liveInserts_,[&](const auto& live) {
        const auto* track=findTrack(live.track);
        const auto instrument=boolProperty(live.worker->grant(),"instrument");
        const auto* slot=track ? &(instrument ? track->vst3Instrument : track->vst3) : nullptr;
        if (live.project==project_.id && slot && slot->id==live.slot && slot->state==live.state &&
            slot->plugin==stringProperty(live.worker->grant(),"class_id") && live.worker->isRunning())
            return false;
        live.worker->retire();
        retiredInserts_.push_back(live.worker);
        return true;
    });
    reapVst3();
}

void ReidomEngine::reapVst3() {
    std::erase_if(retiredInserts_,[](const auto& worker){return worker.use_count()==1;});
}

void ReidomEngine::closeVst3Editors() {
    for (const auto& live : liveInserts_) {
        if (!live.worker->hasEditor()) continue;
        juce::String ignored;
        live.worker->control(reidom::audio::vst3::closeEditor,ignored);
    }
}

juce::var ReidomEngine::vst3Status(const Track& track,bool includeState,bool instrument) const {
    auto result=reidom::audio::vst3SlotVar(instrument ? track.vst3Instrument : track.vst3,includeState);
    if (includeState || !result.isObject()) return result;
    const auto live=liveInsert(track,instrument);
    const auto ready=live && live->isRunning() && live->rateMatches(sampleRate_.load());
    result.getDynamicObject()->setProperty("active",ready);
    result.getDynamicObject()->setProperty("has_editor",ready && live->hasEditor());
    if (live) result.getDynamicObject()->setProperty("dropouts",static_cast<juce::int64>(live->misses()));
    if (ready) result.getDynamicObject()->setProperty("latency_samples",live->latency());
    return result;
}

juce::var ReidomEngine::manageVst3(const juce::var& request) {
    if (!manualEditing_ || recording_.load())
        return error("vst3_edit_mode","Enter manual edit mode and stop recording to manage VST3 plug-ins");
    if (stringProperty(request,"project_id")!=project_.id || doubleProperty(request,"revision",-1)!=project_.revision ||
        doubleProperty(request,"edit_epoch",-1)!=editEpoch_)
        return error("vst3_context","The project or editing mode changed");
    auto* track=findTrack(stringProperty(request,"track_id"));
    if (!track) return error("vst3_track","Track no longer exists");
    const auto action=stringProperty(request,"action");
    const auto instrument=boolProperty(request,"instrument");
    auto& target = instrument ? track->vst3Instrument : track->vst3;
    juce::String reason;
    auto before=project_;
    if (action=="attach") {
        const auto file=reidom::audio::vst3Grant(stringProperty(request,"grant"));
        if (!file.existsAsFile() || file.getSize()>8192)
            return error("vst3_grant","Select a trusted VST3 plug-in in the desktop file picker");
        const auto grant=juce::JSON::parse(file);
        if (!file.deleteFile() || !grant.isObject() || stringProperty(grant,"project_id")!=project_.id ||
            stringProperty(grant,"track_id")!=track->id || boolProperty(grant,"instrument")!=instrument || doubleProperty(grant,"revision",-1)!=project_.revision ||
            doubleProperty(grant,"edit_epoch",-1)!=editEpoch_)
            return error("vst3_grant","VST3 selection is no longer valid");
        const auto cls=stringProperty(grant,"class_id"), name=stringProperty(grant,"name");
        auto slot=target;
        std::size_t slots=0;
        for (const auto& t : project_.tracks)
            slots += t.vst3.id.isNotEmpty() + t.vst3Instrument.id.isNotEmpty();
        if (slot.id.isEmpty() && slots>=maxLive)
            return error("vst3_limit","Up to eight VST3 plug-ins per project");
        if (slot.plugin!=cls) slot={newId("vst3"),cls,name.substring(0,100),{},false};
        if (auto invalid=reidom::audio::readVst3Slot(reidom::audio::vst3SlotVar(slot,true),slot))
            return error("vst3_plugin",*invalid);
        auto worker=reidom::audio::Vst3Live::start(grant,slot,sampleRate_.load(),reason);
        if (!worker) return error("vst3_start",reason);
        std::erase_if(liveInserts_,[&](const auto& live){
            if (live.project!=project_.id || live.track!=track->id || live.slot!=target.id) return false;
            live.worker->retire();
            retiredInserts_.push_back(live.worker); return true;
        });
        target=slot;
        liveInserts_.push_back({project_.id,track->id,slot.id,slot.state,std::move(worker)});
        if (playing_.load()) effectsResetRequested_.store(true);
    } else {
        if (target.id.isEmpty() || stringProperty(request,"slot_id")!=target.id)
            return error("vst3_slot","The target plug-in changed");
        const auto worker=liveInsert(*track,instrument);
        if (action=="open") {
            if (!worker || !worker->control(reidom::audio::vst3::showEditor,reason))
                return error("vst3_editor",reason.isEmpty()?"Reconnect the plug-in first":reason);
            return ok(snapshotBundle());
        }
        if (action=="save") {
            if (!worker || !worker->control(reidom::audio::vst3::saveState,reason))
                return error("vst3_state",reason.isEmpty()?"Reconnect the plug-in first":reason);
            if (reason==target.state) return ok(snapshotBundle());
            target.state=reason;
            for (auto& live : liveInserts_) if (live.worker==worker) live.state=reason;
        } else if (action=="bypass") {
            target.bypass=!target.bypass;
        } else if (action=="remove") {
            target={};
        } else return error("vst3_action","Unknown VST3 action");
    }
    // Making a previously saved plug-in active is not an edit by itself.
    const auto previous=std::ranges::find(before.tracks,track->id,&Track::id);
    if (previous==before.tracks.end() || (instrument ? previous->vst3Instrument : previous->vst3)!=target) {
        undo_.push_back(std::move(before));
        redo_.clear();
        const auto old=project_.revision++;
        const auto id=newId("cmd");
        log_.push_back({id,id,"user","vst3."+action,{},old,project_.revision});
    }
    rebuildAudioSnapshot();
    if (instrument) effectsResetRequested_.store(true);
    return ok(snapshotBundle());
}
} // namespace reidom::engine
