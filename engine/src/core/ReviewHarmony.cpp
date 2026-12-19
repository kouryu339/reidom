#include "ReviewHarmony.h"
#include "../protocol/JsonUtils.h"
#include <numeric>
#include <bit>

namespace reidom::engine {
namespace {
using juce::String;
constexpr const char* names[]={"C","C#","D","Eb","E","F","F#","G","Ab","A","Bb","B"};
int rootOf(String& label) {
    if(label.isEmpty()) return -1;
    const auto natural=String("C D EF G A B").indexOf(label.substring(0,1).toUpperCase());
    if(natural<0 || label[0]==' ') return -1;
    label=label.substring(1);
    const int delta=label.startsWithChar('#')?1:label.startsWithChar('b')?-1:0;
    if(delta) label=label.substring(1);
    return (natural+delta+12)%12;
}
constexpr int tones(std::initializer_list<int> intervals) {
    int mask=0;
    for(int i:intervals) mask|=1<<i;
    return mask;
}
int shift(int mask,int root) {return ((mask<<root)|(mask>>(12-root)))&4095;}
struct Shape { const char* name; int mask; };
constexpr Shape shapes[]={
    {"",tones({0,4,7})},{"m",tones({0,3,7})},{"7",tones({0,4,7,10})},
    {"maj7",tones({0,4,7,11})},{"m7",tones({0,3,7,10})},{"dim",tones({0,3,6})},
    {"sus4",tones({0,5,7})},{"sus2",tones({0,2,7})},{"5",tones({0,7})},
    {"aug",tones({0,4,8})},{"add9",tones({0,2,4,7})},{"6",tones({0,4,7,9})},
    {"m6",tones({0,3,7,9})},{"m7b5",tones({0,3,6,10})},{"dim7",tones({0,3,6,9})}};
constexpr Shape scales[]={{"major",tones({0,2,4,5,7,9,11})},{"minor",tones({0,2,3,5,7,8,10})}};
double coverage(const std::array<double,12>& bins,int mask) {
    double n=0;
    for(int pc=0;pc<12;++pc) if(mask&(1<<pc)) n+=bins[pc];
    return n;
}
}

ReviewHarmony::ReviewHarmony(const ProjectState& project,const TimelineMap& timeline):clock(timeline) {
    annotated=project.chords.size()>0;
    auto key=project.keySignature;
    int tonic=rootOf(key);
    for(auto shape:scales) if(tonic>=0 && key.trim()==shape.name) scale=shift(shape.mask,tonic);
    if(auto* chords=project.chords.getArray()) for(const auto& value:*chords) {
        const auto start=doubleProperty(value,"start_beats");
        auto& s=segments[start];
        s.start=start;
        s.end=start+doubleProperty(value,"duration_beats");
        s.label=stringProperty(value,"name").trim();
        auto symbol=s.label.replace(juce::String::charToString(0x266d),"b").replace(juce::String::charToString(0x266f),"#");
        if(symbol.containsChar('/')) {
            auto slash=symbol.fromFirstOccurrenceOf("/",false,false);
            s.bass=rootOf(slash);
            if(s.bass<0 || slash.isNotEmpty()) {s.bass=-1;continue;}
            symbol=symbol.upToFirstOccurrenceOf("/",false,false);
        }
        s.root=rootOf(symbol);
        if(s.root<0) continue;
        if(symbol=="maj") symbol="";
        if(symbol=="min") symbol="m";
        for(auto shape:shapes) if(symbol==shape.name) s.mask=shift(shape.mask,s.root);
    }
}

void ReviewHarmony::collect(const Note& n) {
    histogram[n.pitch%12]+=n.duration;
    // Only infer bar candidates where no chord lane exists. Cap both bars and sustain fanout.
    auto at=n.start;
    const auto end=n.start+n.duration;
    for(int pass=0;at<end-1e-9;++pass) {
        if(pass==64) {truncated=true;break;}
        Segment* s=nullptr;
        if(annotated) {
            auto it=segments.upper_bound(at);
            if(it!=segments.begin() && std::prev(it)->second.end>at) --it;
            if(it==segments.end() || it->first>=end) break;
            s=&it->second;
        } else {
            const auto m=clock.meterAt(at);
            if(segments.size()>=2048 && !segments.contains(m.barStart)) {truncated=true;break;}
            s=&segments[m.barStart];
            s->start=m.barStart;
            s->end=m.barStart+m.barLength;
        }
        if(s->end<=at) break;
        s->weight[n.pitch%12]+=std::min(end,s->end)-std::max(at,s->start);
        s->lowest=std::min(s->lowest,n.pitch);
        at=s->end;
    }
}
void ReviewHarmony::resolve() {
    for(auto& [start,s]:segments) {
        if(s.label.isNotEmpty()) continue;
        const auto total=std::accumulate(s.weight.begin(),s.weight.end(),0.);
        if(total<=0) continue;
        double best=.83;
        for(int pc=0;pc<12;++pc) for(auto shape:shapes) {
            const auto mask=shift(shape.mask,pc);
            if(std::popcount(unsigned(mask))<3) continue;
            bool supported=true;
            for(int i=0;i<12;++i) if((mask&(1<<i)) && s.weight[i]<total*.08) supported=false;
            const auto score=coverage(s.weight,mask)/total+(pc==s.lowest%12?.03:0.);
            if(supported && score>best) {
                s.root=pc;s.mask=mask;best=score;
                s.label=String(names[pc])+shape.name;
            }
        }
    }
}
juce::var ReviewHarmony::report() const {
    std::vector<juce::var> progression,keys;
    const auto total=std::accumulate(histogram.begin(),histogram.end(),0.);
    if(total>0 && std::count_if(histogram.begin(),histogram.end(),[](auto w){return w>0;})>=5) {
        std::vector<std::pair<double,String>> order;
        for(int pc=0;pc<12;++pc) for(auto shape:scales)
            order.emplace_back(coverage(histogram,shift(shape.mask,pc))/total,String(names[pc])+" "+shape.name);
        std::sort(order.rbegin(),order.rend());
        for(int i=0;i<4;++i) keys.push_back(object({{"key",order[i].second},{"coverage",order[i].first}}));
    }
    int unknown=0,prior=-1;
    for(const auto& [at,s]:segments) {
        if(!s.mask) {++unknown;prior=-1;continue;}
        auto item=object({{"start_beats",at},{"end_beats",s.end},{"bar",clock.meterAt(at).number},
            {"name",s.label},{"lowest_midi",s.lowest<128?juce::var(s.lowest):juce::var{}}});
        if(prior>=0) item.getDynamicObject()->setProperty("root_motion_up",(s.root-prior+12)%12);
        prior=s.root;
        progression.push_back(item);
    }
    return object({{"key_candidates",array(keys)},{"progression",array(progression)},
        {"unresolved_segments",unknown},{"truncated",truncated}});
}
juce::String ReviewHarmony::check(const Note& n,bool bass,juce::var& evidence) const {
    const auto it=segments.upper_bound(n.start);
    if(it!=segments.begin()) {
        const auto& s=std::prev(it)->second;
        const int pc=n.pitch%12;
        if(s.mask && s.end>n.start && std::min(n.duration,s.end-n.start)>=.5) {
            evidence=object({{"chord",s.label},{"start_beats",s.start}});
            if(bass && s.bass>=0 && pc!=s.bass) return "slash_bass_mismatch";
            if(!(s.mask&(1<<pc)) && pc!=s.bass) return bass?"bass_outside_chord":"sustained_non_chord";
            return {};
        }
    }
    if(scale && n.duration>=1 && !(scale&(1<<(n.pitch%12)))) return "outside_declared_key";
    return {};
}
}
