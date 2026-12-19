#include "NotePerformance.h"
#include <algorithm>
#include <cmath>

namespace reidom::audio {
namespace {
bool valid(const juce::var& v, double lo, double hi) {
    return (v.isInt() || v.isInt64() || v.isDouble()) && double(v) >= lo && double(v) <= hi;
}
bool curve(const juce::var& value, Curve& out, bool pitch = false) {
    auto* points = value.getArray();
    if (!points || points->isEmpty() || points->size() > 32) return false;
    for (const auto& pair : *points) {
        const auto* p = pair.getArray();
        if (!p || p->size() != 2 || !valid((*p)[0],0,1) ||
            !valid((*p)[1],pitch ? -200 : 0,pitch ? 200 : 1)) return false;
        const double x = (*p)[0], v = (*p)[1];
        if (!out.empty() && x <= out.back().x) return false;
        // Integrate changes in frequency ratio, so bends never jump in phase.
        const auto y = pitch ? std::exp2(v/1200.) - 1 : v;
        const auto area = out.empty() ? x*y : out.back().integral + .5*(out.back().y+y)*(x-out.back().x);
        out.push_back({x,y,area});
    }
    return true;
}
double sample(const Curve& points, double x, double fallback, bool integral = false) noexcept {
    if (points.empty()) return fallback;
    const auto next = std::upper_bound(points.begin(),points.end(),x,
        [](double u,const CurvePoint& p){return u < p.x;});
    if (next == points.begin()) return next->y * (integral ? x : 1);
    const auto& a = *(next-1);
    const auto y = next == points.end() ? a.y : a.y+(next->y-a.y)*(x-a.x)/(next->x-a.x);
    return integral ? a.integral + .5*(y+a.y)*(x-a.x) : y;
}
}
std::optional<juce::String> readPerformance(const juce::var& input, PerformancePtr& result) {
    result.reset();
    if (input.isVoid()) return {};
    const auto* obj = input.getDynamicObject();
    if (!obj) return "performance: expected object";
    if (obj->getProperties().size() == 0) return {};
    auto p = std::make_shared<Performance>();
    for (const auto& field : obj->getProperties()) {
        const auto key = field.name.toString();
        const auto& v = field.value;
        if (key == "gate" && valid(v,.1,1)) p->gate = v;
        else if (key == "voice_id" && v.isString() && v.toString().trim().isNotEmpty() &&
                 v.toString().length() <= 80 && v.toString() == v.toString().trim()) p->voiceId = v.toString();
        else if (key=="ending" && v.isString() && (v.toString()=="breath" || v.toString()=="rebow"))
            p->rest=v.toString()=="breath" ? .115 : .035;
        else if (key == "transition_ms" && valid(v,5,200)) p->transition = double(v)/1000.;
        else if (key == "legato" && v.isBool()) p->legato = bool(v);
        else if (key == "glide_ms" && valid(v,0,1000)) p->glide = double(v)/1000;
        else if (key == "sustain_beats" && valid(v,0,8)) p->sustain = v;
        else if (key=="articulation" && v.isString() && v.toString().trim().isNotEmpty() && v.toString().length()<=64) p->articulation=v.toString();
        else if (key=="dynamics" && curve(v,p->dynamics)) continue;
        else if (key == "expression" && curve(v,p->expression)) continue;
        else if (key == "pitch_bend" && curve(v,p->bend,true)) continue;
        else if (key == "modulation" && curve(v,p->modulation)) continue;
        else if (key == "aftertouch" && curve(v,p->pressure)) continue;
        else if (key == "vibrato" && v.getDynamicObject()) {
            p->depth = 24;
            for (const auto& param : v.getDynamicObject()->getProperties()) {
                const auto name = param.name.toString();
                if (name == "delay_ms" && valid(param.value,0,5000)) p->delay = double(param.value)/1000;
                else if (name == "rate_hz" && valid(param.value,1,12)) p->rate = param.value;
                else if (name == "depth_cents" && valid(param.value,0,100)) p->depth = param.value;
                else return "Invalid vibrato parameter: " + name;
            }
        } else return "Invalid performance parameter or curve: " + key;
    }
    p->json = input.clone();
    result = std::move(p);
    return {};
}
juce::var withPerformance(juce::var item, const PerformancePtr& p) {
    if (p) item.getDynamicObject()->setProperty("performance",p->json.clone());
    return item;
}
double transitionFor(const juce::String& instrument) {
    if(instrument=="starter.cello" || instrument=="starter.contrabass") return .13;
    if(instrument=="starter.viola") return .105;
    if(instrument=="starter.flute" || instrument=="starter.piccolo") return .045;
    if(instrument=="starter.clarinet" || instrument=="starter.oboe" || instrument=="starter.bassoon") return .065;
    if(instrument=="starter.horn" || instrument=="starter.trombone" || instrument=="starter.tuba") return .115;
    if(instrument=="starter.trumpet") return .08;
    return .085;
}

// Performance rules affect sounding length only, never MIDI timestamps.
double phraseLength(const PerformancePtr& p,double duration) noexcept {
    if(!p || duration<=0 || p->rest==0) return duration;
    return duration-std::min(duration*.35,p->rest);
}
bool mayJoin(const PerformancePtr& prev,const PerformancePtr& next,double gap) noexcept {
    if(prev && prev->rest>0) return false;
    if(prev && next && prev->articulation!=next->articulation) return false;
    return voiceId(next).isEmpty() || (gap<=.06 && gap>=-.15);
}
double connectNotes(const PerformancePtr& a, Gesture& first, int from,
                    const PerformancePtr& b, Gesture& second, int to, double duration, double spacing, double profile) {
    if (voiceId(a)!=voiceId(b) || spacing<=0 || duration<=0) return 0;
    if (b && b->glide > 0) second.slide = std::exp2((from-to)/12.)-1;
    if (!a || !b || !a->legato || !b->legato) return 0;
    if (b->voiceId.isEmpty() && b->transition==0)
        return first.fadeOut = second.fadeIn = std::min(.022,duration*.3);
    // Same-pitch repetitions need a fresh attack. Short runs and wide jumps
    // should not spend most of the destination note in the crossfade.
    if (from==to) return 0;
    const auto interval = std::abs(to-from);
    const auto target = (b->transition>0 ? b->transition : profile) * std::clamp(1.-.045*(interval-2),.45,1.);
    second.phaseAge=first.phaseAge+spacing;
    first.equalPower = second.equalPower = true;
    first.fadeOut = second.fadeIn = std::min({target,duration*.3,spacing*.35});
    return first.fadeOut;
}
double dynamicsAt(const PerformancePtr& p,double position,double fallback) noexcept {
    return p ? sample(p->dynamics,position,fallback) : fallback;
}
void applyPerformance(const Performance& p, const Gesture& g, double t, double length,
                      double& phase, double& gain) noexcept {
    if (length <= 0) return;
    const double x = t/length;
    gain *= sample(p.expression,x,1) * (1 + .25*sample(p.pressure,x,0));
    const auto fade=[&](double x){return g.equalPower ? std::sin(juce::MathConstants<double>::halfPi*x) : x;};
    if (g.fadeIn > 0 && t<g.fadeIn) gain *= fade(t/g.fadeIn);
    if (g.fadeOut > 0 && t>length-g.fadeOut) gain *= fade(std::max(0.,length-t)/g.fadeOut);
    phase += length*sample(p.bend,x,0,true);
    const auto glide = std::min(length,p.glide);
    if (glide > 0) {
        const auto u = std::min(t,glide);
        phase += g.slide*u*(1-.5*u/glide);
    }
    const auto depth = p.depth + 35*sample(p.modulation,x,0);
    const auto age = t + g.phaseAge - (p.depth > 0 ? p.delay : 0);
    if (depth > 0 && age > 0) {
        const auto omega = juce::MathConstants<double>::twoPi*p.rate;
        phase += depth*.00057762265*(std::cos(omega*std::max(0.,age-t))-std::cos(omega*age))/omega;
    }
}
}
