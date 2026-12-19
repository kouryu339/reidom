#pragma once
#include "EngineTypes.h"
#include <map>

namespace reidom::engine {
class ReviewHarmony {
    struct Segment {
        double start=0,end=0;
        juce::String label;
        int root=-1,mask=0,bass=-1,lowest=128;
        std::array<double,12> weight{};
    };
    const TimelineMap& clock;
    std::map<double,Segment> segments;
    std::array<double,12> histogram{};
    int scale=0;
    bool annotated=false;
    bool truncated=false;
public:
    ReviewHarmony(const ProjectState&,const TimelineMap&);
    void collect(const Note&);
    void resolve();
    juce::var report() const;
    // Empty string means insufficient evidence or no outlier.
    juce::String check(const Note&,bool bass,juce::var& evidence) const;
};
}
