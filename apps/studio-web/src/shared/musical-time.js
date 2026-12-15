export function signatureUnits(signature = {}) {
  const numerator = Number(signature.numerator || 4);
  const denominator = Number(signature.denominator || 4);
  return {
    numerator,
    denominator,
    beat: 4 / denominator,
    bar: (numerator * 4) / denominator,
  };
}
export function positionAtBeat(value, signature = {}) {
  return positionInMeter(Math.max(0, Number(value) || 0), 1, signatureUnits(signature));
}

function positionInMeter(beat, firstBar, units) {
  const bar = Math.floor(beat / units.bar),
    within = (beat - bar * units.bar) / units.beat;
  return `${String(bar + firstBar).padStart(3, "0")}.${Math.floor(within) + 1}.${Math.min(4, Math.floor((within % 1) * 4 + 0.001) + 1)}`;
}

function segmentAt(segments, value, key) {
  let first = 0, last = segments.length;
  while (first < last) {
    const middle = (first + last) >>> 1;
    if (segments[middle][key] <= value) first = middle + 1;
    else last = middle;
  }
  return segments[Math.max(0,first - 1)];
}

function validateChanges(changes) {
  if (!Array.isArray(changes) || !changes.length || changes.length > 512 || changes[0].start_beats !== 0 ||
      changes.some(({start_beats}, index) => !Number.isFinite(start_beats) || start_beats < 0 || start_beats > 100000 ||
        (index > 0 && start_beats <= changes[index-1].start_beats))) {
    throw new RangeError("时间变化点须从第 0 拍开始，按时间递增且不重复");
  }
}

export function createTimelineMap(tempoMap, timeSignatures) {
  validateChanges(tempoMap);
  validateChanges(timeSignatures);
  const tempos = [], meters = [];
  for (const {start_beats:beat, bpm} of tempoMap) {
    if (!Number.isFinite(bpm) || bpm < 20 || bpm > 300) throw new RangeError("速度须在 20–300 BPM 之间");
    const previous = tempos.at(-1);
    const seconds = previous ? previous.seconds + (beat - previous.beat) * previous.secondsPerBeat : 0;
    tempos.push({beat,seconds,secondsPerBeat:60/bpm});
  }
  for (const {start_beats:beat, numerator, denominator} of timeSignatures) {
    if (!Number.isInteger(numerator) || numerator < 1 || numerator > 32 ||
        ![1,2,4,8,16,32].includes(denominator)) throw new RangeError("无效拍号");
    const previous = meters.at(-1);
    const bars = previous ? (beat - previous.beat) / previous.units.bar : 0;
    if (Math.abs(bars - Math.round(bars)) > 1e-8) throw new RangeError("拍号只能在小节起点改变");
    const bar = (previous?.bar ?? 1) + Math.round(bars);
    meters.push({beat,bar,units:signatureUnits({numerator,denominator})});
  }

  return {
    secondsAt(beat) {
      const segment = segmentAt(tempos,beat,"beat");
      return segment.seconds + (beat - segment.beat) * segment.secondsPerBeat;
    },
    beatAtSeconds(seconds) {
      const segment = segmentAt(tempos,seconds,"seconds");
      return segment.beat + (seconds - segment.seconds) / segment.secondsPerBeat;
    },
    tempoAt(beat) { return 60 / segmentAt(tempos,beat,"beat").secondsPerBeat; },
    meterAt(beat) {
      const {beat:start,bar,units} = segmentAt(meters,beat,"beat");
      const bars = Math.floor(Math.max(0,beat-start)/units.bar);
      return {...units,number:bar+bars,start:start+bars*units.bar};
    },
    ticks(from, to) {
      const result = [];
      for (const [index,{beat,bar,units}] of meters.entries()) {
        const stop = meters[index+1]?.beat ?? Infinity;
        if (stop<=from || beat>to) continue;
        const first = Math.max(0,Math.ceil((from-beat)/units.beat-1e-8));
        for (let i=first;result.length<16384;++i) {
          const at = beat+i*units.beat;
          if (at>to+1e-8 || at>=stop) break;
          result.push({at,bar:bar+Math.floor(i/units.numerator),beat:i%units.numerator+1,unit:units.beat,
            numerator:units.numerator,change:index>0&&i===0});
        }
      }
      return result;
    },
    positionAt(beat) {
      beat = Math.max(0,beat);
      const segment = segmentAt(meters,beat,"beat");
      return positionInMeter(beat-segment.beat,segment.bar,segment.units);
    },
    beatAtPosition(position) {
      const [bar=1,beat=1,part=1] = String(position).split(".").map(Number);
      if (![bar,beat,part].every(Number.isFinite)) return 0;
      const segment = segmentAt(meters,bar,"bar");
      return segment.beat + Math.max(0,bar-segment.bar)*segment.units.bar +
        (Math.max(1,beat)-1+(Math.max(1,part)-1)/4)*segment.units.beat;
    },
  };
}

const clocks = new WeakMap();
export function projectTimeline(project) {
  const cached = clocks.get(project);
  if (cached) return cached;
  const clock = createTimelineMap(
    project.tempo_map?.length ? project.tempo_map : [{start_beats:0,bpm:120}],
    project.time_signatures?.length ? project.time_signatures.map((sig,i)=>i===0 ? {start_beats:0,...sig} : sig)
      : [{start_beats:0,numerator:4,denominator:4}],
  );
  clocks.set(project,clock);
  return clock;
}
export function beatAtPosition(position, signature = {}) {
  const units = signatureUnits(signature);
  const [bar = 1, beat = 1, part = 1] = String(position || "1.1.1")
    .split(".")
    .map(Number);
  if (![bar, beat, part].every(Number.isFinite)) return 0;
  return Math.max(
    0,
    (bar - 1) * units.bar + (beat - 1 + (part - 1) / 4) * units.beat,
  );
}
