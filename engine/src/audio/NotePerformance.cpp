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
        else if (key == "legato" && v.isBool()) p->legato = bool(v);
        else if (key == "glide_ms" && valid(v,0,1000)) p->glide = double(v)/1000;
        else if (key == "sustain_beats" && valid(v,0,8)) p->sustain = v;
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
double connectNotes(const PerformancePtr& a, Gesture& first, int from,
                    const PerformancePtr& b, Gesture& second, int to, double duration) {
    if (b && b->glide > 0) second.slide = std::exp2((from-to)/12.)-1;
    if (!a || !b || !a->legato || !b->legato) return 0;
    first.fadeOut = second.fadeIn = std::min(.022,duration*.3);
    return first.fadeOut;
}
void applyPerformance(const Performance& p, const Gesture& g, double t, double length,
                      double& phase, double& gain) noexcept {
    if (length <= 0) return;
    const double x = t/length;
    gain *= sample(p.expression,x,1) * (1 + .25*sample(p.pressure,x,0));
    if (g.fadeIn > 0) gain *= std::min(1.,t/g.fadeIn);
    if (g.fadeOut > 0) gain *= std::clamp((length-t)/g.fadeOut,0.,1.);
    phase += length*sample(p.bend,x,0,true);
    const auto glide = std::min(length,p.glide);
    if (glide > 0) {
        const auto u = std::min(t,glide);
        phase += g.slide*u*(1-.5*u/glide);
    }
    const auto depth = p.depth + 35*sample(p.modulation,x,0);
    const auto age = t - (p.depth > 0 ? p.delay : 0);
    if (depth > 0 && age > 0) {
        const auto omega = juce::MathConstants<double>::twoPi*p.rate;
        phase += depth*.00057762265*(1-std::cos(omega*age))/omega;
    }
}
}
