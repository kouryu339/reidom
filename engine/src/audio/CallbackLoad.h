#pragma once
#include <juce_core/juce_core.h>
#include <algorithm>
#include <atomic>
#include <cmath>

namespace reidom::audio {
// One producer (device callback). Readers get approximate, independent gauges.
// Includes all rendering and reset paths, not just the currently playing song.
class CallbackLoad {
    std::atomic<double> average{0}, recentPeak{0}, budgetMs{0};
    std::atomic<int64_t> misses{0};
public:
    void reset() noexcept {average=0;recentPeak=0;budgetMs=0;misses=0;}
    struct Scope {
        CallbackLoad& owner;
        int frames;
        double rate;
        double start=juce::Time::getMillisecondCounterHiRes();
        ~Scope() {
            if(frames<=0 || rate<=0) return;
            const auto budget=1000.*frames/rate;
            const auto elapsed=std::max(0.,juce::Time::getMillisecondCounterHiRes()-start);
            const auto ratio=elapsed/budget;
            constexpr auto order=std::memory_order_relaxed;
            if(elapsed>budget) owner.misses.fetch_add(1,order);
            const auto mean=owner.average.load(order);
            owner.average.store(mean+(ratio-mean)*(1.-std::exp(-budget/400.)),order);
            owner.recentPeak.store(std::max(ratio,owner.recentPeak.load(order)*std::exp(-budget/2000.)),order);
            owner.budgetMs.store(budget,order);
        }
    };
    juce::var report() const {
        auto* data=new juce::DynamicObject();
        data->setProperty("budget_ms",budgetMs.load());
        data->setProperty("load_percent",average.load()*100.);
        data->setProperty("recent_peak_percent",recentPeak.load()*100.);
        data->setProperty("deadline_misses",static_cast<juce::int64>(misses.load()));
        return juce::var(data);
    }
};
}
