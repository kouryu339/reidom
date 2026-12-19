#include "BankReadAhead.h"
#include "NoteSchedule.h"
#include "../core/ReidomEngine.h"

namespace reidom::audio {
void PageBudget::warm(std::span<const unsigned char> bytes) noexcept {
    // Touch only requested pages. The snapshot owns the mapping until this pass ends.
    constexpr size_t page=4096;
    while(!bytes.empty() && !full()) {
        const auto* address=bytes.data();
        const volatile unsigned char* mapped=address;
        (void)*mapped;
        ++touched;
        const auto step=page-(reinterpret_cast<uintptr_t>(address)%page);
        bytes=bytes.subspan(std::min(step,bytes.size()));
    }
}
}

namespace reidom::engine {
void ReidomEngine::runReadAhead(std::stop_token stop) {
    uint64_t generation=0;
    double last=-1,covered=-1;
    while(!stop.stop_requested()) {
        auto snapshot=audioSnapshot_.load();
        const auto beat=playheadBeats_.load();
        if(snapshot && (generation!=snapshot->generation || beat!=last)) {
            const auto& clock=snapshot->timeline;
            const auto now=clock.secondsAt(beat);
            const bool reset=generation!=snapshot->generation || beat<last || now>covered;
            const double start=reset?now:std::max(now,covered-.025);
            const auto end=now+.32;
            audio::PageBudget pages;
            const auto scan=[&](double from,double to) {
                if(to<=from) return;
                const auto firstBeat=clock.beatAtSeconds(from), lastBeat=clock.beatAtSeconds(to);
                for(const auto& track:snapshot->tracks) {
                    if(!track.audible || track.instrument || !audio::mappedBankBytes(track.soundFont)) continue;
                    const auto [first,limit]=audio::noteWindow(track.notes,track.noteEndPrefix,firstBeat,lastBeat);
                    for(size_t i=first;i<limit;++i) {
                        if(pages.full() || stop.stop_requested()) return;
                        const auto& n=track.notes[i];
                        if(n.audibleEndBeat<=firstBeat) continue;
                        audio::warmLayers(pages,track.soundFont,n.pitch,n.velocity,n.layerMask,
                            from-n.startSeconds,to-n.startSeconds,n.endSeconds-n.startSeconds);
                    }
                }
            };
            if(snapshot->loop) {
                const auto boundary=clock.secondsAt(snapshot->loopEndBeat);
                scan(start,std::min(end,boundary));
                if(end>boundary) {
                    const auto loop=clock.secondsAt(snapshot->loopStartBeat);
                    scan(loop,std::min(boundary,loop+end-boundary));
                }
            } else scan(start,end);
            prefetchTouches_.fetch_add(pages.touched,std::memory_order_relaxed);
            if(pages.full()) prefetchLimits_.fetch_add(1,std::memory_order_relaxed);
            last=beat;
            generation=snapshot->generation;
            covered=end;
        }
        // Do not retain an old project while waiting.
        snapshot.reset();
        readAheadWake_.wait(playing_.load()?60:150);
    }
}
}
