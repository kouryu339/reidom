#include "../core/ReidomEngine.h"
#include "../core/MixSettings.h"
#include <algorithm>
#include <cmath>
#include <set>

namespace reidom::engine {
std::optional<juce::String> ReidomEngine::setMaster(const juce::var &payload) {
    if (!payload.isObject())
        return "Expected master settings";
    for (const auto &item : payload.getDynamicObject()->getProperties()) {
        if (item.name==juce::Identifier("bus_effects") || item.name==juce::Identifier("room_size") ||
            item.name==juce::Identifier("room_return")) continue;
        if (item.name==juce::Identifier("limiter") || item.name==juce::Identifier("bus_gains")) continue;
        if (item.name == juce::Identifier("mute")) {
            if (!item.value.isBool())
                return "Master mute must be boolean";
        } else if (item.name == juce::Identifier("volume")) {
            if ((!item.value.isDouble() && !item.value.isInt() && !item.value.isInt64()) ||
                !std::isfinite(static_cast<double>(item.value)) ||
                static_cast<double>(item.value) < 0 || static_cast<double>(item.value) > 1.5)
                return "Master volume must be between 0 and 1.5";
        } else
            return "Unknown master setting";
    }
    auto bus=project_.master.bus;
    if(!readBusSettings(payload,bus)) return "Invalid master limiter, room settings or group rack";
    project_.master.bus=bus;
    project_.master.volume = doubleProperty(payload, "volume", project_.master.volume);
    project_.master.mute = boolProperty(payload, "mute", project_.master.mute);
    return std::nullopt;
}
juce::var ReidomEngine::transportState() {
    return ok(object({{"project_id", project_.id},
                      {"revision", project_.revision},
                      {"edit_epoch", editEpoch_},
                      {"audio_interruption", static_cast<juce::int64>(audioInterruptionCount_)},
                      {"beat", playheadBeats_.load()},
                      {"transport", transportVar()}}));
}
juce::var ReidomEngine::audition(const juce::var &request) {
    if (!manualEditing_)
        return error("edit_mode_conflict", "Enter manual edit mode to audition notes");
    if (stringProperty(request, "method") == "instrument.audition") {
        if (stringProperty(request, "project_id") != project_.id ||
            doubleProperty(request, "edit_epoch", -1) != static_cast<double>(editEpoch_))
            return error("preview_context_changed", "Project or edit mode changed");
        const auto instrument = stringProperty(request, "instrument");
        auto starter = reidom::audio::starterInstrument(instrument);
        if (!starter.bank && !juce::StringArray{"piano", "lead", "guitar", "bass", "pad", "drums", "soundfont"}.contains(instrument))
            return error("invalid_instrument", "Unknown built-in sound");
        if (project_.master.mute || project_.master.volume == 0)
            return error("master_muted", juce::String::fromUTF8("请先开启主输出"));
        if (!audioDeviceManager_.getCurrentAudioDevice())
            return error("audio_unavailable", juce::String::fromUTF8("请先在设备设置中选择音频输出"));
        auto preview = std::make_shared<PreviewNote>();
        preview->soundFont = std::move(starter);
        if (instrument=="soundfont") {
            const auto& requestFont=property(request,"soundfont");
            if (const auto* track=findTrack(stringProperty(request,"track_id"))) preview->soundFont=track->soundFont;
            if (auto failure=reidom::audio::readSoundFont(requestFont,preview->soundFont))
                return error("invalid_soundfont",*failure);
        }
        preview->voice = voiceForInstrument(instrument, {});
        preview->pitch = instrument == "drums" || instrument == "bass" ? 36 : 60;
        if (preview->soundFont.bank) {
            const auto [pitch,velocity]=reidom::audio::soundFontPreviewNote(preview->soundFont);
            preview->pitch=pitch;
            preview->velocity=velocity;
        }
        preview->gain = 0.13;
        preview->pan = 0.0;
        preview->started = juce::Time::getMillisecondCounterHiRes() * 0.001;
        preview->duration = 0.65;
        previewNote_.store(std::move(preview));
        return ok(object({{"accepted", true}}));
    }
    const auto *track = findTrack(stringProperty(request, "track_id"));
    if (!track)
        return error("unknown_track", "Select a track first");
    const auto pitch = intProperty(request, "pitch", -1);
    if (pitch < 0 || pitch > 127)
        return error("invalid_pitch", "Pitch must be between 0 and 127");
    auto preview = std::make_shared<PreviewNote>();
    preview->trackId = track->id;
    preview->voice = voiceForInstrument(track->instrument, track->role);
    preview->pitch = pitch;
    preview->velocity=std::clamp(intProperty(request, "velocity", 90), 1, 127);
    preview->gain=track->volume * preview->velocity / 127.0;
    preview->pan = track->pan;
    preview->started = juce::Time::getMillisecondCounterHiRes() * 0.001;
    preview->duration = 0.45;
    previewNote_.store(std::move(preview));
    return ok(object({{"accepted", true}}));
}
juce::var ReidomEngine::audioTelemetry() const {
    std::vector<juce::var> tracks;
    std::vector<juce::var> inserts;
    const auto snapshot = audioSnapshot_.load();
    const auto current = snapshot && snapshot->generation == meterGeneration_.load();
    std::set<const audio::SoundFontBank*> banks;
    juce::int64 bytes=0,mapped=0;
    if (snapshot)
        for (std::size_t i = 0; i < snapshot->tracks.size() && i < trackPeaks_.size(); ++i) {
            const auto& track=snapshot->tracks[i];
            const auto size=static_cast<juce::int64>(audio::residentBankBytes(track.soundFont));
            const auto fileBytes=static_cast<juce::int64>(audio::mappedBankBytes(track.soundFont));
            if(track.soundFont.bank && banks.insert(track.soundFont.bank.get()).second) {
                bytes+=size;
                mapped+=fileBytes;
            }
            tracks.push_back(object({{"track_id",track.id},{"bank_bytes",size},{"mapped_bank_bytes",fileBytes},
                                     {"peak", current ? trackPeaks_[i].load() : 0.0f}}));
        }
    for (const auto& track : project_.tracks) {
        if (track.vst3.id.isNotEmpty())
            inserts.push_back(object({{"track_id",track.id},{"status",vst3Status(track,false)}}));
        if (track.vst3Instrument.id.isNotEmpty())
            inserts.push_back(object({{"track_id",track.id},{"instrument",true},{"status",vst3Status(track,false,true)}}));
    }
    return ok(object({{"schema", "reidom-audio-telemetry/v1"},
                      {"project_id", project_.id},
                      {"revision", project_.revision}, {"edit_epoch", editEpoch_},
                      {"library_generation", libraryGeneration_},
                      {"vst3",array(inserts)},
                      {"callback",callbackLoad_.report()},{"unique_bank_bytes",bytes},{"unique_mapped_bank_bytes",mapped},
                      {"prefetch_page_touches",static_cast<juce::int64>(prefetchTouches_.load())},
                      {"prefetch_budget_hits",static_cast<juce::int64>(prefetchLimits_.load())},
                      {"practice_peak", practicePeak_.load(std::memory_order_relaxed)},
                      {"momentary_lufs", current ? momentary_.load() : -160.f},
                      {"true_peak", current ? truePeak_.load() : 0.f},
                      {"master_peak", current ? masterPeak_.load() : 0.0f},
                      {"clipping", current && masterPeak_.load() >= 1.0f},
                      {"tracks", array(tracks)}}));
}
} // namespace reidom::engine
