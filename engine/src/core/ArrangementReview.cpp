#include "ReidomEngine.h"
#include "ProjectTiming.h"
#include "ReviewHarmony.h"
#include "../protocol/JsonUtils.h"
#include <algorithm>
#include <map>
#include <queue>
#include <tuple>

namespace reidom::engine {
namespace {
struct Event {
    const Clip& clip;
    const Note& note;
    double start, end;
};
juce::String profileFor(const Track& t) {
    if(t.instrument=="drums" || t.instrument=="drum-kit" || t.instrument=="starter.drums" ||
        t.instrument=="starter.snare" || t.role=="drums" || t.role=="percussion") return "drums";
    if(juce::StringArray{"starter.flute","starter.piccolo","starter.oboe","starter.clarinet",
        "starter.bassoon","starter.horn","starter.trombone","starter.trumpet","starter.tuba"}.contains(t.instrument))
        return "wind";
    if(t.instrument=="starter.violin") return "solo_string";
    if(t.instrument=="starter.viola" || t.instrument=="starter.cello" || t.instrument=="starter.contrabass") return "strings";
    if(t.role=="bass" || t.instrument=="bass" || t.instrument=="starter.bass" || t.instrument=="electric-bass") return "bass";
    return "pitched";
}
struct Line {
    const Event* last=nullptr;
    const Event* phrase=nullptr;
    int fast=0;
    bool warned=false;
};
struct Motion {const Event *from,*to;};
juce::var location(const Event& e) {
    return object({{"clip_id",e.clip.id},{"note_id",e.note.id},{"pitch",e.note.pitch},
        {"channel",e.note.channel},{"voice_id",audio::voiceId(e.note.performance)},
        {"start_beats",e.start},{"end_beats",e.end}});
}
}

juce::var ReidomEngine::reviewArrangement(const ProjectState& project,const juce::var& request) {
    const auto clock=makeProjectTimeline(project);
    if(!clock) return error("invalid_timeline","Cannot locate notes on the project timeline");
    std::map<juce::String,std::vector<Event>> parts;
    std::map<juce::String,juce::String> profiles;
    for(const auto& t:project.tracks) profiles.emplace(t.id,profileFor(t));
    const auto overrides=property(request,"profiles");
    if(!overrides.isVoid()) {
        if(!overrides.isObject()) return error("invalid_profiles","Expected track ID to profile map");
        const juce::StringArray allowed{"drums","wind","solo_string","strings","bass","pitched"};
        for(const auto& field:overrides.getDynamicObject()->getProperties()) {
            const auto it=profiles.find(field.name.toString());
            if(it==profiles.end() || !field.value.isString() || !allowed.contains(field.value.toString()))
                return error("invalid_profiles","Unknown track ID or review profile: "+field.name.toString());
            it->second=field.value.toString();
        }
    }
    for(const auto& clip:project.clips)
        for(const auto& note:clip.notes) {
            const double start=note.start;
            parts[clip.trackId].push_back({clip,note,start,start+note.duration});
        }

    std::vector<juce::var> rows;
    ReviewHarmony harmony(project,*clock);
    for(const auto& t:project.tracks) if(profiles.at(t.id)!="drums")
        for(const auto& e:parts[t.id]) harmony.collect(e.note);
    harmony.resolve();
    for(const auto& track:project.tracks) {
        const auto& profile=profiles.at(track.id);
        const bool drums=profile=="drums",wind=profile=="wind";
        const bool bowed=profile=="strings" || profile=="solo_string";
        const bool solo=wind || profile=="solo_string" || track.voices.monophonic;
        const bool bass=profile=="bass" || (profile=="strings" && track.instrument=="starter.contrabass");
        auto sound=track.soundFont.bank ? track.soundFont : audio::starterInstrument(track.instrument);
        const bool usesBank=track.vst3Instrument.id.isEmpty() || track.vst3Instrument.bypass;
        const auto playable=usesBank && !sound.packMissing ?
            audio::soundFontKeyMap(sound) : juce::String{};
        auto& notes=parts[track.id];
        std::vector<const Event*> order;
        for(const auto& e:notes) order.push_back(&e);
        std::sort(order.begin(),order.end(),[](auto a,auto b){
            return std::tie(a->start,a->note.pitch,a->clip.id,a->note.id) <
                   std::tie(b->start,b->note.pitch,b->clip.id,b->note.id);
        });
        std::priority_queue<double,std::vector<double>,std::greater<>> ends;
        std::map<std::pair<int,int>,const Event*> pitches;
        std::map<std::pair<int,juce::String>,const Event*> lines;
        std::map<std::pair<int,juce::String>,Line> history;
        std::vector<Motion> simultaneous;
        int phrases=0;
        std::vector<juce::var> examples;
        std::map<juce::String,int> counts;
        int peak=0, assigned=0, overlaps=0, total=0;
        const Event* previous=nullptr;
        for(const auto* e:order) {
            const auto& n=e->note;
            const auto voice=audio::voiceId(n.performance);
            if(voice.isNotEmpty()) ++assigned;
            while(!ends.empty() && ends.top()<=e->start+1e-9) ends.pop();
            if(!ends.empty()) ++overlaps;
            ends.push(e->end);
            peak=std::max(peak,static_cast<int>(ends.size()));
            auto flag=[&](const juce::String& code,const Event* other=nullptr,bool playback=false,juce::var evidence={}) {
                ++total;
                if(++counts[code]>3) return;
                auto example=object({{"code",code},{"kind",playback?"playback":"listen"},
                    {"bar",clock->meterAt(e->start).number},{"seconds",clock->secondsAt(e->start)},{"note",location(*e)}});
                if(other) example.getDynamicObject()->setProperty("related",location(*other));
                if(!evidence.isVoid()) example.getDynamicObject()->setProperty("evidence",evidence);
                examples.push_back(example);
            };
            if(usesBank && sound.packMissing && previous==nullptr) flag("missing_sound_pack",nullptr,true);
            if(playable.isNotEmpty() && playable[n.pitch]=='0') flag("unmapped_sample_key",nullptr,true);
            if(!drums) {
                juce::var evidence;
                const auto code=harmony.check(n,bass,evidence);
                if(code.isNotEmpty()) flag(code,nullptr,false,evidence);
            }
            if(!previous || previous->start!=e->start) simultaneous.clear();
            if(!drums && (solo || voice.isNotEmpty() || (bowed && ends.size()==1))) {
                auto& h=history[{n.channel,voice}];
                const auto* prior=h.last;
                const double gap=prior?clock->secondsBetween(prior->end,e->start):0;
                const bool restart=!prior || gap>.35 || (prior->note.performance && prior->note.performance->rest>0);
                if(restart) {
                    h.phrase=e; h.fast=0; h.warned=false; ++phrases;
                } else if(prior->start<e->start) {
                    const auto spacing=clock->secondsBetween(prior->start,e->start);
                    const auto leap=std::abs(n.pitch-prior->note.pitch);
                    if(leap>12 && spacing<.45)
                        flag("rapid_leap",prior,false,object({{"semitones",leap},{"spacing_ms",spacing*1000}}));
                    h.fast=spacing<.075?h.fast+1:0;
                    if(h.fast==5 && (wind || bowed)) flag("rapid_run",prior);
                    if(voice.isNotEmpty() && simultaneous.size()<64) {
                        for(const auto& m:simultaneous) if(m.from->start==prior->start && m.to->note.channel==n.channel &&
                            m.from->note.pitch>prior->note.pitch && m.to->note.pitch<n.pitch) {
                            flag("voice_crossing",m.to,false,object({{"from",location(*prior)},{"other_from",location(*m.from)}}));
                            break;
                        }
                        simultaneous.push_back({prior,e});
                    }
                }
                const auto duration=clock->secondsBetween(h.phrase->start,e->end);
                if(!h.warned && (wind || bowed) && duration>(wind?12.:10.)) {
                    flag(wind?"breath_window":"bow_window",h.phrase,false,object({{"continuous_seconds",duration}}));
                    h.warned=true;
                }
                h.last=e;
            }
            if(track.voices.monophonic && previous && previous->start==e->start)
                flag("mono_simultaneous_onset",previous,true);
            auto& pitch=pitches[{n.channel,n.pitch}];
            if(pitch && pitch->end>e->start+1e-9)
                flag(pitch->start==e->start?"doubled_onset":"same_pitch_overlap",pitch);
            if(!pitch || pitch->end<e->end) pitch=e;
            auto& line=lines[{n.channel,voice}];
            if(line && line->end>e->start+1e-9 && line->note.pitch!=n.pitch) {
                const auto overlap=clock->secondsAt(std::min(line->end,e->end))-clock->secondsAt(e->start);
                if(voice.isNotEmpty() && (line->start==e->start || overlap>.2))
                    flag("voice_collision",line);
                else if(voice.isEmpty() && solo && !track.voices.monophonic && overlap>.2)
                    flag("solo_polyphony",line);
                else if(voice.isEmpty() && !track.voices.monophonic && overlap>.2 &&
                    ((n.performance && n.performance->legato) || (line->note.performance && line->note.performance->legato)))
                    flag("unassigned_legato_overlap",line);
            }
            if(!line || line->end<e->end) line=e;
            previous=e;
        }
        juce::var byCode(new juce::DynamicObject());
        for(const auto& [key,value]:counts) byCode.getDynamicObject()->setProperty(key,value);
        rows.push_back(object({{"track_id",track.id},{"name",track.name},{"monophonic",track.voices.monophonic},
            {"instrument",track.instrument},{"profile",profile},{"percussion",drums},{"line_phrase_starts",phrases},
            {"notes",static_cast<int>(notes.size())},{"max_polyphony",peak},{"overlapping_onsets",overlaps},
            {"voice_assigned_notes",assigned},{"finding_count",total},{"counts",byCode},{"examples",array(examples)}}));
    }
    return ok(object({{"schema","reidom-arrangement-review/v1"},{"project_id",project.id},
        {"revision",static_cast<juce::int64>(project.revision)},{"tracks",array(rows)},
        {"key_signature",project.keySignature},{"harmony",harmony.report()},
        {"chord_source",project.chords.size()?"declared":"bar_candidates"},
        {"scope","written_notes_only"},{"examples_per_code",3}}));
}
}
