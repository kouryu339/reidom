#pragma once
#include "EngineTypes.h"

namespace reidom::engine {
inline bool readBusSettings(const juce::var& value, audio::BusSettings& settings) {
    const auto limiter=property(value,"limiter");
    if(!limiter.isVoid()) {
        if(!limiter.isBool()) return false;
        settings.limiter=bool(limiter);
    }
    const auto readLevel=[&](const char* key,double& dest) {
        const auto v=property(value,key);
        if(v.isVoid()) return true;
        if(!(v.isInt()||v.isInt64()||v.isDouble()) || !(double(v)>=0 && double(v)<=1)) return false;
        dest=double(v);
        return true;
    };
    if(!readLevel("room_size",settings.roomSize) || !readLevel("room_return",settings.roomReturn)) return false;
    const auto racks=property(value,"bus_effects");
    if(!racks.isVoid()) {
        if(!racks.isArray() || racks.size()!=4) return false;
        for(int i=0;i<4;++i) {
            if(!racks[i].isObject()) return false;
            audio::TrackEffectSettings fx;
            readEffectSettings(fx,racks[i]);
            const auto normalized=effectSettingsVar(fx);
            for(const auto& section:racks[i].getDynamicObject()->getProperties()) {
                const auto known=normalized.getProperty(section.name,{});
                if(!known.isObject() || !section.value.isObject()) return false;
                for(const auto& field:section.value.getDynamicObject()->getProperties()) {
                    const auto expected=known.getProperty(field.name,{});
                    const auto& v=field.value;
                    if(expected.isVoid()) return false;
                    if(expected.isBool()) { if(!v.isBool()) return false; }
                    else if(!(v.isInt()||v.isInt64()||v.isDouble()) ||
                            !(std::abs(double(v)-double(expected))<.0001)) return false;
                }
            }
            settings.effects[i]=fx;
        }
    }
    const auto groups=property(value,"bus_gains");
    if(groups.isVoid()) return true;
    if(!groups.isArray() || groups.size()!=4) return false;
    for(int i=0;i<4;++i) {
        auto v=groups[i];
        if(!(v.isInt() || v.isInt64() || v.isDouble()) || !(double(v)>=0 && double(v)<=1.5)) return false;
        settings.groups[i]=double(v);
    }
    return true;
}
inline juce::var masterSettings(const ProjectState::Master& m) {
    auto result=object({{"volume",m.volume},{"mute",m.mute}});
    auto* out=result.getDynamicObject();
    if(m.bus.roomSize!=.64) out->setProperty("room_size",m.bus.roomSize);
    if(m.bus.roomReturn!=1.) out->setProperty("room_return",m.bus.roomReturn);
    if(m.bus.effects!=audio::BusSettings{}.effects) {
        juce::Array<juce::var> racks;
        for(const auto& fx:m.bus.effects) racks.add(effectSettingsVar(fx));
        out->setProperty("bus_effects",racks);
    }
    if(m.bus.limiter) result.getDynamicObject()->setProperty("limiter",true);
    if(m.bus.groups!=audio::BusSettings{}.groups) {
        juce::Array<juce::var> gains;
        for(double gain:m.bus.groups) gains.add(gain);
        result.getDynamicObject()->setProperty("bus_gains",gains);
    }
    return result;
}
inline juce::var voiceCurves(const Track& track) {
    juce::Array<juce::var> rows;
    for(const auto& line:track.voices.curves)
        rows.add(object({{"voice_id",line.id},{"expression",audio::gainPointsVar(line.expression)},
                         {"dynamics",audio::gainPointsVar(line.dynamics)}}));
    return rows;
}

inline bool readVoices(const juce::var& item, VoicePlan& plan) {
    const auto mono=property(item,"monophonic"), rows=property(item,"voice_curves");
    if(!mono.isVoid() && !mono.isBool()) return false;
    if(!mono.isVoid()) plan.monophonic=bool(mono);
    if(rows.isVoid()) return true;
    if(!rows.isArray() || rows.size()>32) return false;
    plan.curves.clear();
    for(const auto& row:*rows.getArray()) {
        const auto id=property(row,"voice_id");
        VoiceCurve line;
        line.id=id.toString();
        if(!id.isString() || line.id.length()>80 || line.id.trim()!=line.id) return false;
        for(const auto& other:plan.curves) if(other.id==line.id) return false;
        const auto read=[&](const char* name,auto& points) {
            const auto data=property(row,name);
            if(data.isVoid()) return true;
            if(audio::readGainPoints(data,points)) return false;
            for(const auto& point:points) if(point.gain>1.) return false;
            return true;
        };
        if(!read("expression",line.expression) || !read("dynamics",line.dynamics) ||
            (line.expression.empty() && line.dynamics.empty())) return false;
        plan.curves.push_back(std::move(line));
    }
    return true;
}
inline bool readSends(const juce::var& item, audio::Routing& routing) {
    const auto group=property(item,"bus"), send=property(item,"room_send");
    if(!group.isVoid() && (!(group.isInt() || group.isInt64() || group.isDouble()) ||
        !(double(group)>=0 && double(group)<=4 && std::floor(double(group))==double(group)))) return false;
    if(!send.isVoid() && (!(send.isInt() || send.isInt64() || send.isDouble()) ||
        !(double(send)>=0 && double(send)<=1))) return false;
    routing={intProperty(item,"bus",routing.group),doubleProperty(item,"room_send",routing.send)};
    return true;
}
inline bool readRouting(const juce::var& item, Track& track) {
    if(!readSends(item,track.routing)) return false;
    const auto map=property(item,"articulation_map");
    if(map.isVoid()) return true;
    if(!map.isArray() || map.size()>64) return false;
    track.switches.clear();
    for(auto& row:*map.getArray()) {
        const auto name=property(row,"name"), key=property(row,"key");
        if(!name.isString() || name.toString().trim().isEmpty() || name.toString().length()>64 ||
           (!key.isInt() && !key.isInt64()) || double(key)<0 || double(key)>127 ||
           !track.switches.emplace(name.toString(),int(key)).second) return false;
    }
    return true;
}
inline juce::var switchMap(const Track& track) {
    juce::Array<juce::var> map;
    for(const auto& [name,key]:track.switches) map.add(object({{"name",name},{"key",key}}));
    return map;
}
} // namespace reidom::engine
