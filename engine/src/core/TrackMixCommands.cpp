#include "ReidomEngine.h"
#include "MixSettings.h"

#include <algorithm>
#include <cmath>

namespace reidom::engine {

namespace {
bool finiteNumber(const juce::var& value) {
    return (value.isDouble() || value.isInt() || value.isInt64()) && std::isfinite(static_cast<double>(value));
}
}  // namespace

std::optional<juce::String> ReidomEngine::mutateRoute(const juce::var& payload) {
    const auto trackId = stringProperty(payload, "track_id");
    auto* track = findTrack(trackId);
    if (track == nullptr) return "Unknown track: " + trackId;
    const auto state = property(payload, "state");
    const auto* updates = state.getDynamicObject();
    if (updates == nullptr || updates->getProperties().size() == 0) return "Route update requires state";
    auto routing=track->routing;
    if(!readSends(state,routing)) return "Invalid group or room send";
    auto voices=track->voices;
    if(!readVoices(state,voices)) return "Invalid monophonic mode or voice curves";
    std::optional<std::vector<reidom::audio::TrackGainFade>> fades;
    std::optional<std::vector<reidom::audio::TrackGainPoint>> points;
    for (const auto& entry : updates->getProperties()) {
        const auto& name = entry.name;
        if(name==juce::Identifier("bus") || name==juce::Identifier("room_send")) continue;
        if(name==juce::Identifier("monophonic") || name==juce::Identifier("voice_curves")) continue;
        if (name == juce::Identifier("gain_fades")) {
            fades.emplace();
            if (auto failure = reidom::audio::readGainFades(entry.value, *fades)) return failure;
        } else if (name == juce::Identifier("gain_points")) {
            points.emplace();
            if (auto failure = reidom::audio::readGainPoints(entry.value, *points)) return failure;
        } else if (name == juce::Identifier("volume") || name == juce::Identifier("pan")) {
            if (!finiteNumber(entry.value)) return "Invalid numeric track control: " + name.toString();
        } else if (name == juce::Identifier("mute") || name == juce::Identifier("solo") ||
                   name == juce::Identifier("arm") || name == juce::Identifier("monitor")) {
            if (!entry.value.isBool()) return "Invalid track switch: " + name.toString();
        } else {
            return "Unknown track control: " + name.toString();
        }
    }
    track->routing=routing;
    track->voices=std::move(voices);
    assignBool(state, "mute", track->mute);
    assignBool(state, "solo", track->solo);
    assignBool(state, "arm", track->arm);
    assignBool(state, "monitor", track->monitor);
    track->volume = std::clamp(doubleProperty(state, "volume", track->volume), 0.0, 1.5);
    track->pan = std::clamp(doubleProperty(state, "pan", track->pan), -1.0, 1.0);
    if (fades) track->gainFades = std::move(*fades);
    if (points) track->gainPoints = std::move(*points);
    return std::nullopt;
}

std::optional<juce::String> ReidomEngine::mutateEffects(const juce::var& payload) {
    const auto trackId = stringProperty(payload, "track_id");
    auto* track = findTrack(trackId);
    if (track == nullptr) return "Unknown track: " + trackId;
    const auto effect = stringProperty(payload, "effect").toLowerCase();
    if (effect.isEmpty()) return "Effect name is required";
    auto allSettings = effectSettingsVar(track->effects);
    auto settings = property(allSettings, effect.toRawUTF8());
    auto* effectObject = settings.getDynamicObject();
    if (effectObject == nullptr) return "Unknown built-in effect: " + effect;

    const auto enabled = property(payload, "enabled");
    const auto parameters = property(payload, "parameters");
    const auto* updates = parameters.getDynamicObject();
    if ((!enabled.isVoid() && !enabled.isBool()) || (!parameters.isVoid() && updates == nullptr))
        return "Invalid effect update";
    if (enabled.isVoid() && (updates == nullptr || updates->getProperties().size() == 0))
        return "Effect update requires enabled or parameters";
    if (updates != nullptr) {
        for (const auto& entry : updates->getProperties()) {
            if (entry.name == juce::Identifier("enabled") ||
                !effectObject->hasProperty(entry.name) || !finiteNumber(entry.value))
                return "Invalid parameter for " + effect + ": " + entry.name.toString();
            effectObject->setProperty(entry.name, entry.value);
        }
    }
    if (!enabled.isVoid()) effectObject->setProperty("enabled", enabled);
    readEffectSettings(track->effects, allSettings);
    return std::nullopt;
}

}  // namespace reidom::engine
