#include "SampleImport.h"
#include <charconv>
#include <cmath>

namespace reidom::audio::samples {
namespace {
double number(String s) {
    const auto v=s.trim().trimCharactersAtStart("+").toStdString();
    double n=0;
    auto end=v.data()+v.size();
    auto r=std::from_chars(v.data(),end,n);
    if(r.ec!=std::errc{} || r.ptr!=end || !std::isfinite(n) || std::abs(n)>100000000)
        throw String("Invalid instrument value: ")+s.substring(0,40);
    return n;
}
int integer(const String& s) {
    auto v=number(s);
    if(std::trunc(v)!=v) throw String("Expected an integer sample parameter");
    return static_cast<int>(v);
}
int pitch(String s) {
    s=s.toLowerCase();
    const int note=String("c d ef g a b").indexOfChar(s[0]);
    if(note<0) return integer(s);
    auto accidental=s[1]=='#'?1:s[1]=='b'?-1:0;
    auto octave=integer(s.substring(accidental?2:1));
    if(octave< -1 || octave>9) throw String("Invalid note octave");
    return (octave+1)*12+note+accidental;
}
struct Layer {
    Zone zone;
    int transpose=0;
    bool loop=false;
};
void opcode(Layer& l,const String& k,const String& v) {
    auto& z=l.zone;
    if(k=="sample") z.path=v.unquoted();
    else if(k=="key") z.root=z.low=z.high=pitch(v);
    else if(k=="lokey") z.low=pitch(v);
    else if(k=="hikey") z.high=pitch(v);
    else if(k=="pitch_keycenter") z.root=pitch(v);
    else if(k=="lovel") z.soft=integer(v);
    else if(k=="hivel") z.loud=integer(v);
    else if(k=="pitch_keytrack") z.scale=integer(v);
    else if(k=="tune" || k=="pitch") z.tune=integer(v);
    else if(k=="transpose") {
        int semitones=integer(v);
        if(std::abs(semitones)>120) throw String("Invalid transpose");
        l.transpose=semitones;
    }
    else if(k=="volume") z.db=number(v);
    else if(k=="seq_length") z.sequence=integer(v);
    else if(k=="seq_position") z.position=integer(v);
    else if(k=="sw_last") z.keySwitch=pitch(v);
    else if(k=="xfin_locc1") z.inLow=integer(v);
    else if(k=="xfin_hicc1") z.inHigh=integer(v);
    else if(k=="xfout_locc1") z.outLow=integer(v);
    else if(k=="xfout_hicc1") z.outHigh=integer(v);
    else if(k=="loop_crossfade") z.loopFade=number(v);
    else if(k=="ampeg_hold") z.hold=number(v);
    else if(k=="ampeg_decay") z.decay=number(v);
    else if(k=="ampeg_sustain") z.sustain=number(v);
    else if(k=="trigger" && v=="release") z.trigger=Trigger::release;
    else if(k=="ampeg_attack") z.attack=number(v);
    // Static envelopes have no modulated parameters to re-evaluate.
    else if(k=="ampeg_dynamic" && (v=="0" || v=="1")) return;
    else if(k=="loop_start") z.loopStart=integer(v);
    else if(k=="loop_end") z.loopEnd=integer(v)+1;
    else if(k=="loop_mode" && (v=="loop_continuous" || v=="loop_sustain")) {
        l.loop=true;
        z.oneShot=false;
        z.sustainLoop=v=="loop_sustain";
    }
    else if(k=="loop_mode" && (v=="no_loop" || v=="one_shot")) {
        l.loop=false;
        z.oneShot=v=="one_shot";
    }
    else if(k=="group") z.group=integer(v);
    else if(k=="off_by") z.offBy=integer(v);
    else if(k=="trigger" && v=="attack") z.trigger=Trigger::attack;
    else if(k=="trigger" && v=="first") z.trigger=Trigger::first;
    else if(k=="trigger" && v=="legato") z.trigger=Trigger::legato;
    else if(k=="ampeg_release") {
        z.release=number(v);
        if(z.release<0 || z.release>maxReleaseSeconds) throw String("Invalid ampeg_release (0–100 seconds)");
    }
    else if(k=="group_label" || k=="region_label") return;
    else throw String("Unsupported SFZ opcode: ")+k;
}
} // namespace

Zones readSfz(const String& text) {
    Layer global,master,group,region;
    Layer* current=nullptr;
    String prefix;
    Zones result;
    auto flush=[&] {
        if(current!=&region) return;
        auto z=region.zone;
        if(z.path.isEmpty() || result.size()>=4096) throw String("Missing sample or too many regions");
        if(z.group!=z.offBy || z.group<0 || z.group>127 || (z.group && !z.oneShot) ||
           (z.oneShot && z.trigger!=Trigger::attack))
            throw String("Expected one_shot attack with matching group and off_by (1–127)");
        if(z.sequence<1 || z.sequence>128 || z.position<1 || z.position>z.sequence ||
           z.keySwitch < -1 || z.keySwitch>127 || z.inLow<0 || z.inHigh>127 || z.inLow>z.inHigh ||
           z.outLow<0 || z.outHigh>127 || z.outLow>z.outHigh || z.loopFade<0 || z.loopFade>10 ||
           z.hold<0 || z.hold>17 || z.decay<0 || z.decay>17 || z.sustain<0 || z.sustain>100)
            throw String("Invalid SFZ sequence, switch, crossfade or envelope");
        z.tune+=region.transpose*100;
        z.path=prefix+z.path;
        if(!region.loop) z.loopStart=z.loopEnd=0;
        else if(!z.loopEnd) z.loopEnd=-1;
        result.push_back(z);
    };
    for(auto line:juce::StringArray::fromLines(text)) {
        line=line.upToFirstOccurrenceOf("//",false,false).trim();
        if(line.length()>8192) throw String("SFZ line too long");
        while(line.isNotEmpty()) {
            if(line.startsWithChar('<')) {
                flush();
                const auto header=line.upToFirstOccurrenceOf(">",true,false);
                if(header=="<control>") current=nullptr;
                else if(header=="<global>") { global=master=group=Layer{}; current=&global; }
                else if(header=="<master>") { master=global; current=&master; }
                else if(header=="<group>") { group=master; current=&group; }
                else if(header=="<region>") { region=group; current=&region; }
                else throw String("Unsupported SFZ header: ")+header.substring(0,40);
                line=line.substring(header.length()).trimStart();
                continue;
            }
            const int eq=line.indexOfChar('=');
            if(eq<1 || eq>64) throw String("Invalid SFZ: expected opcode=value");
            auto k=line.substring(0,eq).trim();
            line=line.substring(eq+1).trimStart();
            int end=0;
            while(end<line.length() && line[end]!='<' && !juce::CharacterFunctions::isWhitespace(line[end])) ++end;
            if(k=="sample" || k=="default_path") {
                int next=line.indexOfAnyOf("=<");
                if(next<0) end=line.length();
                else if(line[next]=='<') end=next;
                else {
                    end=next;
                    while(end>0 && juce::CharacterFunctions::isWhitespace(line[end-1])) --end;
                    while(end>0 && !juce::CharacterFunctions::isWhitespace(line[end-1])) --end;
                }
            }
            auto value=line.substring(0,end).trim();
            if(value.isEmpty()) throw String("Missing SFZ value");
            line=line.substring(end).trimStart();
            if(!current && k=="default_path") {
                prefix=value.unquoted().replaceCharacter('\\','/');
                if(prefix.isNotEmpty() && !prefix.endsWithChar('/')) prefix+="/";
            } else if(current) {
                opcode(*current,k,value);
                if(current==&global) master=global;
                if(current==&global || current==&master) group=master;
            } else throw String("Unsupported SFZ control: ")+k;
        }
    }
    flush();
    return result;
}

Zones readMapping(const String& text, bool bitwig) {
    if(text.contains("<!") && (text.containsIgnoreCase("<!DOCTYPE") || text.containsIgnoreCase("<!ENTITY")))
        throw String("XML entities are not supported");
    int depth=0,tags=0;
    for(auto p=text.getCharPointer(); !p.isEmpty();) {
        if(p.getAndAdvance()!='<') continue;
        if(++tags>20000) throw String("Instrument XML is too large");
        const bool close=*p=='/',skip=*p=='?' || *p=='!';
        juce::juce_wchar last=0,quote=0;
        while(!p.isEmpty()) {
            const auto ch=p.getAndAdvance();
            if(!quote && ch=='>') break;
            if(quote && ch==quote) quote=0;
            else if(!quote && (ch==34 || ch==39)) quote=ch;
            last=ch;
        }
        if(!skip && last!='/') depth+=close?-1:1;
        if(depth>64 || depth<0) throw String("Invalid instrument XML nesting");
    }
    const auto xml=juce::parseXML(text);
    if(!xml || !xml->hasTagName(bitwig?"multisample":"DecentSampler"))
        throw String("Invalid instrument XML");
    Zones out;
    auto add=[&](Zone z) {
        if(z.path.isEmpty() || out.size()>=4096) throw String("Missing path or too many regions");
        out.push_back(z);
    };
    if(bitwig) {
        for(auto* s:xml->getChildWithTagNameIterator("sample")) {
            Zone z;
            z.path=s->getStringAttribute("file");
            if(s->getIntAttribute("sample-start") || s->getIntAttribute("round-robin")>0)
                throw String("Sample offsets and round-robin are not supported");
            z.db=s->getDoubleAttribute("gain");
            if(auto* key=s->getChildByName("key")) {
                z.root=key->getIntAttribute("root",60);
                z.low=key->getIntAttribute("low",0); z.high=key->getIntAttribute("high",127);
                z.tune=juce::roundToInt(number(key->getStringAttribute("tune","0")));
                z.scale=juce::roundToInt(100*number(key->getStringAttribute("track","1")));
            }
            if(auto* vel=s->getChildByName("velocity")) {
                z.soft=vel->getIntAttribute("low",1); z.loud=vel->getIntAttribute("high",127);
            }
            if(auto* loop=s->getChildByName("loop"); loop && loop->getStringAttribute("mode")!="off") {
                if(loop->getStringAttribute("mode")!="loop") throw String("Unsupported Bitwig loop mode");
                z.loopStart=loop->getIntAttribute("start"); z.loopEnd=loop->getIntAttribute("stop");
            }
            add(z);
        }
    } else {
        auto* groups=xml->getChildByName("groups");
        if(!groups) throw String("No Decent Sampler groups");
        for(auto* g:groups->getChildWithTagNameIterator("group")) {
            for(auto* s:g->getChildWithTagNameIterator("sample")) {
                Zone z;
                z.path=s->getStringAttribute("path");
                for(auto* e:{groups,g,s}) {
                    if(e->hasAttribute("seqPosition") || e->hasAttribute("seqMode") ||
                       e->getStringAttribute("trigger","attack")!="attack" || e->getIntAttribute("start")!=0 ||
                       e->getChildByName("conditions"))
                        throw String("Unsupported Decent Sampler switching, offset or trigger");
                    z.low=e->getIntAttribute("loNote",z.low); z.high=e->getIntAttribute("hiNote",z.high);
                    z.root=e->getIntAttribute("rootNote",z.root);
                    z.soft=e->getIntAttribute("loVel",z.soft); z.loud=e->getIntAttribute("hiVel",z.loud);
                    z.attack=e->getDoubleAttribute("attack",z.attack);
                    if(e->hasAttribute("volume")) {
                        auto v=e->getStringAttribute("volume").trim();
                        z.db+=v.endsWithIgnoreCase("dB")?number(v.dropLastCharacters(2)):20*std::log10(number(v));
                    }
                    if(e->hasAttribute("tuning")) {
                        const double tuning=number(e->getStringAttribute("tuning"));
                        if(std::abs(tuning)>120) throw String("Invalid tuning");
                        z.tune+=juce::roundToInt(100*tuning);
                    }
                }
                if(s->getBoolAttribute("loopEnabled",s->hasAttribute("loopEnd"))) {
                    z.loopStart=s->getIntAttribute("loopStart"); z.loopEnd=s->getIntAttribute("loopEnd",-1);
                }
                add(z);
            }
        }
    }
    return out;
}
} // namespace reidom::audio::samples
