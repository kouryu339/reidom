#pragma once

#include <algorithm>
#include <cmath>
#include <iterator>
#include <optional>
#include <vector>

namespace reidom::engine {

struct TempoChange { double beat = 0, bpm = 120; };
struct MeterChange { double beat = 0; int numerator = 4, denominator = 4; };
struct MusicalPosition { int bar = 1, beat = 1, part = 1; };

// Coordinates on the score are always quarter-note beats.
class TimelineMap {
public:
    TimelineMap() : tempos_{{0,0,.5}}, meters_{{0,1,1,4}} {}
    static std::optional<TimelineMap> create(const std::vector<TempoChange>& tempos,
                                             const std::vector<MeterChange>& meters) {
        if (tempos.empty() || meters.empty() || tempos.size() > 512 || meters.size() > 512 ||
            tempos.front().beat != 0 || meters.front().beat != 0) return std::nullopt;
        TimelineMap map;
        map.tempos_.clear();
        map.meters_.clear();
        map.tempos_.reserve(tempos.size());
        map.meters_.reserve(meters.size());
        for (const auto& tempo : tempos) {
            if (!validBeat(tempo.beat) || !std::isfinite(tempo.bpm) || tempo.bpm < 20 || tempo.bpm > 300 ||
                (!map.tempos_.empty() && tempo.beat <= map.tempos_.back().beat)) return std::nullopt;
            const auto seconds = map.tempos_.empty() ? 0.0 : map.secondsAt(tempo.beat);
            map.tempos_.push_back({tempo.beat, seconds, 60.0 / tempo.bpm});
        }
        for (const auto& meter : meters) {
            if (!validBeat(meter.beat) || !validMeter(meter) ||
                (!map.meters_.empty() && meter.beat <= map.meters_.back().beat)) return std::nullopt;
            int bar = 1;
            if (!map.meters_.empty()) {
                const auto& previous = map.meters_.back();
                const auto bars = (meter.beat - previous.beat) / previous.barLength;
                if (std::abs(bars - std::round(bars)) > 1e-8) return std::nullopt;
                bar = previous.bar + static_cast<int>(std::llround(bars));
            }
            const double unit = 4.0 / meter.denominator;
            map.meters_.push_back({meter.beat, bar, unit, meter.numerator * unit});
        }
        return map;
    }

    double secondsAt(double beat) const noexcept {
        const auto& tempo = segment(tempos_, beat, &TempoSegment::beat);
        return tempo.seconds + (beat - tempo.beat) * tempo.secondsPerBeat;
    }
    double beatAtSeconds(double seconds) const noexcept {
        const auto& tempo = segment(tempos_, seconds, &TempoSegment::seconds);
        return tempo.beat + (seconds - tempo.seconds) / tempo.secondsPerBeat;
    }
    double secondsBetween(double start, double end) const noexcept { return secondsAt(end) - secondsAt(start); }
    double tempoAt(double beat) const noexcept { return 60.0 / segment(tempos_, beat, &TempoSegment::beat).secondsPerBeat; }

    struct MeterAt { double pulseBeat, barStart, barLength; int number; };
    MeterAt meterAt(double beat) const noexcept {
        const auto& meter = segment(meters_, beat, &MeterSegment::beat);
        const auto offset = std::max(0.0,beat-meter.beat);
        const auto bars = std::floor(offset / meter.barLength);
        const auto pulses = std::floor(offset / meter.unit);
        return {meter.beat + pulses * meter.unit, meter.beat + bars * meter.barLength,
            meter.barLength, meter.bar + static_cast<int>(bars)};
    }

    MusicalPosition positionAt(double beat) const noexcept {
        beat = std::max(0.0, beat);
        const auto& meter = segment(meters_, beat, &MeterSegment::beat);
        return positionInMeter(beat - meter.beat, meter.bar, meter.unit, meter.barLength);
    }
    double beatAtPosition(MusicalPosition position) const noexcept {
        const auto& meter = segment(meters_, position.bar, &MeterSegment::bar);
        return meter.beat + beatInMeter(position, meter.bar, meter.unit, meter.barLength);
    }

    // Fixed-meter projects use the same rules without allocating a tempo map on hot paths.
    static MusicalPosition fixedPosition(double beat, int numerator, int denominator) noexcept {
        const auto unit = 4.0 / denominator;
        return positionInMeter(std::max(0.0,beat), 1, unit, numerator * unit);
    }
    static double fixedBeat(MusicalPosition position, int numerator, int denominator) noexcept {
        const auto unit = 4.0 / denominator;
        return beatInMeter(position, 1, unit, numerator * unit);
    }

private:
    struct TempoSegment { double beat, seconds, secondsPerBeat; };
    struct MeterSegment { double beat; int bar; double unit, barLength; };
    std::vector<TempoSegment> tempos_;
    std::vector<MeterSegment> meters_;

    static bool validBeat(double beat) {
        return std::isfinite(beat) && beat >= 0 && beat <= 100000;
    }
    static bool validMeter(const MeterChange& meter) {
        const auto d = meter.denominator;
        return meter.numerator >= 1 && meter.numerator <= 32 &&
            d >= 1 && d <= 32 && (d & (d - 1)) == 0;
    }
    template<class Segment, class Key>
    static const Segment& segment(const std::vector<Segment>& entries, Key key, Key Segment::*field) noexcept {
        const auto found = std::upper_bound(entries.begin(), entries.end(), key,
            [field](Key target, const auto& entry) { return target < entry.*field; });
        return found == entries.begin() ? entries.front() : *std::prev(found);
    }
    static MusicalPosition positionInMeter(double offset, int firstBar, double unit, double barLength) noexcept {
        const auto bars = static_cast<int>(std::floor(offset / barLength));
        const auto beats = (offset - bars * barLength) / unit;
        const auto whole = std::floor(beats);
        return {firstBar + bars, static_cast<int>(whole) + 1,
            std::clamp(static_cast<int>(std::floor((beats - whole) * 4 + 0.001)) + 1, 1, 4)};
    }
    static double beatInMeter(MusicalPosition position, int firstBar, double unit, double barLength) noexcept {
        return std::max(0,position.bar - firstBar) * barLength +
            ((std::max(1,position.beat) - 1) + (std::max(1,position.part) - 1) * 0.25) * unit;
    }
};
} // namespace reidom::engine
