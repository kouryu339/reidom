#include "NoteTransform.h"
#include "NoteEditBounds.h"
#include <algorithm>
#include <cmath>
#include <map>
#include <set>

namespace reidom::engine {
namespace {
void expect(bool ok,const juce::String& why) {
    if(!ok) throw why;
}
double number(const juce::var& v,double low,double high,const char* key) {
    expect((v.isInt() || v.isInt64() || v.isDouble()) && double(v)>=low && double(v)<=high,
           juce::String("Invalid transform parameter: ")+key);
    return double(v);
}
// Stable per note: changing input order or the selection does not reroll an
// existing note. Unsigned arithmetic deliberately wraps.
double noise(const juce::String& id,uint32_t seed) {
    uint32_t n=static_cast<uint32_t>(id.hashCode())^seed;
    n=(n^(n>>16))*0x7feb352du;
    n=(n^(n>>15))*0x846ca68bu;
    return double(n^(n>>16))/2147483648.-1.;
}

void run(Clip& clip,const juce::var& ids,const juce::var& params) {
    expect(ids.isArray() && ids.size()>0 && ids.size()<=4096,"Select 1..4096 explicit note IDs");
    std::set<juce::String> wanted;
    for(const auto& id:*ids.getArray())
        expect(id.isString() && id.toString().isNotEmpty() && wanted.insert(id.toString()).second,"Invalid or duplicate note ID");
    std::vector<Note*> notes;
    for(auto& note:clip.notes)
        if(wanted.contains(note.id)) {
            expect(note.start>=clip.start && note.start<clip.start+clip.duration,"Note outside transform clip");
            notes.push_back(&note);
        }
    expect(notes.size()==wanted.size(),"Unknown note in transform selection");
    std::sort(notes.begin(),notes.end(),[](auto* a,auto* b){
        return std::tie(a->start,a->pitch,a->id)<std::tie(b->start,b->pitch,b->id);
    });
    const auto kind=stringProperty(params,"kind");
    if(kind!="velocity_ramp") for(auto* n:notes)
        expect(n->splitId.isEmpty(),"Timing transforms require complete notes; join split ties first");
    expect(params.isObject() && kind.isNotEmpty(),"Missing transform kind");
    juce::StringArray allowed{"kind"};
    const auto read=[&](const char* key,double lo,double hi) {
        allowed.add(key);
        return number(property(params,key),lo,hi,key);
    };
    const auto integer=[&](const char* key,int lo,int hi) {
        const auto v=read(key,lo,hi);
        expect(v==std::floor(v),juce::String("Expected integer: ")+key);
        return static_cast<int>(v);
    };
    const auto move=[&](Note& note,double delta) {
        NoteEditBounds bounds;
        bounds.include(clip,note);
        note.start+=std::clamp(delta,bounds.firstMove,bounds.lastMove);
    };
    if(kind=="humanize") {
        const auto seed=static_cast<uint32_t>(integer("seed",0,2147483647));
        const auto offset=read("timing_beats",0,.25);
        const auto range=integer("velocity_range",0,40);
        for(auto* n:notes) {
            move(*n,offset*noise(n->id,seed));
            n->velocity=std::clamp(n->velocity+juce::roundToInt(range*noise(n->id,seed^0x9e3779b9u)),1,127);
        }
    } else if(kind=="velocity_ramp") {
        const auto first=integer("from",1,127), last=integer("to",1,127);
        const double start=notes.front()->start,span=notes.back()->start-start;
        expect(span>0,"A ramp needs at least two onsets");
        for(auto* n:notes) n->velocity=juce::roundToInt(first+(last-first)*(n->start-start)/span);
    } else if(kind=="swing" || kind=="groove") {
        const auto grid=read("grid_beats",kMinimumNoteBeats,4);
        const auto strength=read("strength",0,1);
        std::vector<double> offsets;
        if(kind=="swing") offsets={0,grid*(2*read("ratio",.5,.75)-1)};
        else {
            allowed.add("offsets");
            const auto list=property(params,"offsets");
            expect(list.isArray() && list.size()>=2 && list.size()<=64,"Expected 2..64 groove offsets");
            for(const auto& entry:*list.getArray())
                offsets.push_back(number(entry,-grid*.49,grid*.49,"offsets"));
        }
        for(auto* n:notes) {
            const auto tick=static_cast<size_t>(std::round((n->start-clip.start)/grid));
            const auto target=clip.start+tick*grid+offsets[tick%offsets.size()];
            move(*n,(target-n->start)*strength);
        }
    } else if(kind=="strum") {
        const auto spread=read("spread_beats",0,.5);
        const auto direction=stringProperty(params,"direction");
        allowed.add("direction");
        expect(direction=="up" || direction=="down","Use up (low to high) or down (high to low)");
        for(size_t i=0;i<notes.size();) {
            size_t end=i+1;
            while(end<notes.size() && notes[end]->start==notes[i]->start) ++end;
            for(size_t j=i;end-i>1 && j<end;++j) {
                auto& n=*notes[j];
                const auto rank=direction=="up"?j-i:end-1-j;
                const auto shift=spread*double(rank)/double(end-i-1);
                expect(n.duration-shift>=kMinimumNoteBeats && n.start+shift<clip.start+clip.duration,
                       "Strum exceeds note or clip; reduce spread_beats");
                n.start+=shift;
                n.duration-=shift;
            }
            i=end;
        }
    } else if(kind=="legato") {
        const auto maxGap=read("max_gap_beats",0,4);
        // Do not connect across a rest, a chord, or an unselected note.
        using Line=std::pair<int,juce::String>;
        std::map<Line,std::map<double,Note*>> lines;
        for(auto& n:clip.notes) {
            auto& line=lines[{n.channel,audio::voiceId(n.performance)}];
            auto [it,unique]=line.emplace(n.start,&n);
            if(!unique) it->second=nullptr;
        }
        for(auto& [key,line]:lines) {
            Note* prev=nullptr;
            for(auto [at,n]:line) {
                if(!n || !wanted.contains(n->id)) {prev=nullptr;continue;}
                if(prev && (!prev->performance || !prev->performance->rest) && at-prev->start>=kMinimumNoteBeats &&
                   std::abs(at-(prev->start+prev->duration))<=maxGap) {
                    prev->duration=at-prev->start;
                    for(auto* entry:{prev,n}) {
                        if(entry->performance && entry->performance->legato) continue;
                        auto p=entry->performance ? entry->performance->json.clone() : object({});
                        p.getDynamicObject()->setProperty("legato",true);
                        if(auto error=audio::readPerformance(p,entry->performance)) throw *error;
                    }
                }
                prev=n;
            }
        }
    } else throw juce::String("Unknown note transform: ")+kind;
    for(const auto& field:params.getDynamicObject()->getProperties())
        expect(allowed.contains(field.name.toString()),"Unexpected transform field: "+field.name.toString());
}
}

std::optional<juce::String> transformNotes(Clip& clip,const juce::var& ids,const juce::var& fields) {
    auto draft=clip;
    try { run(draft,ids,fields); }
    catch(const juce::String& reason) {return reason;}
    clip=std::move(draft);
    return std::nullopt;
}
} // namespace reidom::engine
