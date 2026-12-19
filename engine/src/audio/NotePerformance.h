#pragma once
#include <juce_core/juce_core.h>
#include <optional>
#include <vector>

namespace reidom::audio {
struct CurvePoint { double x, y, integral; };
using Curve = std::vector<CurvePoint>;
struct Performance {
    juce::var json;
    Curve expression, bend, modulation, pressure, dynamics;
    juce::String articulation;
    juce::String voiceId;
    double transition = 0, rest = 0;
    double gate = 1, sustain = 0, glide = 0;
    double delay = .35, rate = 5.5, depth = 0;
    bool legato = false;
};
using PerformancePtr = std::shared_ptr<const Performance>;
std::optional<juce::String> readPerformance(const juce::var&, PerformancePtr&);
juce::var withPerformance(juce::var, const PerformancePtr&);
struct Gesture {
    bool equalPower = false;
    double phaseAge=0;
    double slide = 0, fadeIn = 0, fadeOut = 0;
};
inline juce::String voiceId(const PerformancePtr& p) { return p ? p->voiceId : juce::String{}; }
double transitionFor(const juce::String&);
double phraseLength(const PerformancePtr&,double duration) noexcept;
bool mayJoin(const PerformancePtr&,const PerformancePtr&,double gap) noexcept;
double connectNotes(const PerformancePtr&, Gesture&, int, const PerformancePtr&, Gesture&, int,
                    double duration, double spacing, double profile);
double dynamicsAt(const PerformancePtr&,double position,double fallback) noexcept;
void applyPerformance(const Performance&, const Gesture&, double elapsed, double length,
                      double& phase, double& gain) noexcept;
}
