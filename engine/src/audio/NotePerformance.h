#pragma once
#include <juce_core/juce_core.h>
#include <optional>
#include <vector>

namespace reidom::audio {
struct CurvePoint { double x, y, integral; };
using Curve = std::vector<CurvePoint>;
struct Performance {
    juce::var json;
    Curve expression, bend, modulation, pressure;
    double gate = 1, sustain = 0, glide = 0;
    double delay = .35, rate = 5.5, depth = 0;
    bool legato = false;
};
using PerformancePtr = std::shared_ptr<const Performance>;
std::optional<juce::String> readPerformance(const juce::var&, PerformancePtr&);
juce::var withPerformance(juce::var, const PerformancePtr&);
struct Gesture {
    double slide = 0, fadeIn = 0, fadeOut = 0;
};
double connectNotes(const PerformancePtr&, Gesture&, int, const PerformancePtr&, Gesture&, int, double);
void applyPerformance(const Performance&, const Gesture&, double elapsed, double length,
                      double& phase, double& gain) noexcept;
}
