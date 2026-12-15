#include "ProjectTiming.h"

namespace reidom::engine {
std::optional<TimelineMap> makeProjectTimeline(const ProjectState& state) {
    auto tempos = state.tempoChanges;
    auto meters = state.meterChanges;
    tempos.insert(tempos.begin(),{0,state.transport.tempo});
    meters.insert(meters.begin(),{0,state.numerator,state.denominator});
    return TimelineMap::create(tempos,meters);
}

std::optional<juce::String> readProjectTiming(const juce::var& tempo, const juce::var& meter, ProjectState& state) {
    auto next = ProjectState{};
    next.transport.tempo = state.transport.tempo;
    next.numerator = state.numerator; next.denominator = state.denominator;
    next.tempoChanges = state.tempoChanges; next.meterChanges = state.meterChanges;
    auto read = [](const juce::var& entry,const char* key) {
        const auto value = property(entry,key);
        return value.isInt() || value.isInt64() || value.isDouble() ? static_cast<double>(value) : -1.0;
    };
    if (!tempo.isVoid()) {
        const auto* list = tempo.getArray();
        if (!list || list->isEmpty() || list->size()>512 || read(list->getFirst(),"start_beats")!=0)
            return "Tempo map must begin at beat zero and contain up to 512 changes";
        next.tempoChanges.clear();
        next.transport.tempo = read(list->getFirst(),"bpm");
        for (int i=1;i<list->size();++i)
            next.tempoChanges.push_back({read((*list)[i],"start_beats"),read((*list)[i],"bpm")});
    }
    if (!meter.isVoid()) {
        const auto* list = meter.getArray();
        if (!list || list->isEmpty() || list->size()>512 || read(list->getFirst(),"start_beats")!=0)
            return "Time-signature map must begin at beat zero and contain up to 512 changes";
        next.meterChanges.clear();
        for (int i=0;i<list->size();++i) {
            const auto n=read((*list)[i],"numerator"), d=read((*list)[i],"denominator");
            if (!(n>=1 && n<=32 && d>=1 && d<=32) || n!=std::floor(n) || d!=std::floor(d))
                return "Invalid time signature";
            const auto numerator=static_cast<int>(n), denominator=static_cast<int>(d);
            if (i==0) { next.numerator=numerator; next.denominator=denominator; }
            else next.meterChanges.push_back({read((*list)[i],"start_beats"),numerator,denominator});
        }
    }
    if (!makeProjectTimeline(next)) return "Tempo changes must be ordered and valid; time signatures must change at bar starts";
    state.transport.tempo=next.transport.tempo;
    state.numerator=next.numerator; state.denominator=next.denominator;
    state.tempoChanges=std::move(next.tempoChanges); state.meterChanges=std::move(next.meterChanges);
    return std::nullopt;
}

juce::var tempoMapVar(const ProjectState& state) {
    std::vector<juce::var> result{object({{"start_beats",0},{"bpm",state.transport.tempo}})};
    for (const auto& point : state.tempoChanges)
        result.push_back(object({{"start_beats",point.beat},{"bpm",point.bpm}}));
    return array(result);
}
juce::var timeSignaturesVar(const ProjectState& state) {
    std::vector<juce::var> result{object({{"start_beats",0},{"numerator",state.numerator},{"denominator",state.denominator}})};
    for (const auto& point : state.meterChanges)
        result.push_back(object({{"start_beats",point.beat},{"numerator",point.numerator},{"denominator",point.denominator}}));
    return array(result);
}
} // namespace reidom::engine
