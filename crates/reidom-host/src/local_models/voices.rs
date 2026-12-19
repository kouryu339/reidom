use super::output::Note;
use serde::Serialize;

#[derive(Clone, Default, Serialize)]
pub(super) struct Hint {
    pub voice_id: String,
    pub phrase_index: usize,
    pub join_candidate: bool,
}

// These are local hypotheses, not instrument classifications. Each lane can
// accept only one note per onset. Bound work even for pathological dense inputs.
pub(super) fn analyse(notes: &[Note], bpm: f64) -> Vec<Option<Hint>> {
    let beat = 60. / bpm;
    let mut order: Vec<_> = (0..notes.len()).collect();
    order.sort_by(|&a, &b| {
        notes[a]
            .start_seconds
            .total_cmp(&notes[b].start_seconds)
            .then_with(|| notes[a].pitch.total_cmp(&notes[b].pitch))
    });
    let mut hints = vec![None; notes.len()];
    let mut lanes: Vec<(usize, usize)> = Vec::new();
    for i in order {
        let n = &notes[i];
        let best = lanes
            .iter()
            .enumerate()
            .filter_map(|(lane, &(j, _))| {
                let prev = &notes[j];
                let gap = n.start_seconds - prev.end_seconds;
                let span = n.start_seconds - prev.start_seconds;
                let interval = (n.pitch - prev.pitch).abs() as f64;
                // Allow slight legato overlaps but not a second line over a held note.
                if span < 0.035 || gap < -(span * 0.4).min(0.12) {
                    return None;
                }
                let cost = interval + 3. * (gap.abs() / beat).min(3.);
                Some((lane, cost, gap, interval))
            })
            .min_by(|a, b| a.1.total_cmp(&b.1));
        let (lane, join) = match best {
            Some((lane, _, gap, interval)) => {
                if gap > (beat * 0.6).clamp(0.18, 0.5) || interval > 12. {
                    lanes[lane].1 += 1;
                }
                lanes[lane].0 = i;
                (
                    lane,
                    gap <= (beat * 0.09).min(0.055) && (0.5..=7.).contains(&interval),
                )
            }
            None if lanes.len() < 64 => {
                lanes.push((i, 1));
                (lanes.len() - 1, false)
            }
            None => continue,
        };
        hints[i] = Some(Hint {
            voice_id: format!("v{}", lane + 1),
            phrase_index: lanes[lane].1,
            join_candidate: join,
        });
    }
    hints
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn separate_chords_hold_bass_and_restart_after_rest() {
        let n = |pitch, start_seconds, end_seconds| Note {
            pitch,
            start_seconds,
            end_seconds,
            velocity: None,
        };
        let input = [
            n(74., 0.48, 1.),
            n(48., 0., 2.),
            n(72., 0., 0.51),
            n(60., 0., 0.5),
            n(62., 0.48, 1.),
            n(74., 1., 1.4),
            n(76., 2., 2.5),
        ];
        let h = analyse(&input, 120.);
        let at = |i: usize| h[i].as_ref().unwrap();
        assert_eq!(at(0).voice_id, at(2).voice_id);
        assert_eq!(at(4).voice_id, at(3).voice_id);
        assert_ne!(at(0).voice_id, at(4).voice_id);
        assert_ne!(at(1).voice_id, at(4).voice_id);
        assert!(at(0).join_candidate && at(4).join_candidate);
        assert!(!at(5).join_candidate && !at(6).join_candidate);
        assert_eq!(at(6).phrase_index, 2);
    }
}
