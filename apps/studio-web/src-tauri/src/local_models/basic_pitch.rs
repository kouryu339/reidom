use super::output::Note;
use anyhow::{ensure, Result};
use ort::{session::Session, value::Tensor};
use std::path::Path;

// Spotify Basic Pitch ICASSP 2022, v0.4.0 inference.py and constants.py.
// Keep the middle 142 frames and project their times onto the actual PCM hop.
pub const RATE: usize = 22050;
const WINDOW: usize = 43844;
const EDGE: usize = 15;
const FRAMES: usize = 172;
const HOP: usize = WINDOW - 2 * EDGE * 256;
const STEP: f64 = HOP as f64 / (FRAMES - 2 * EDGE) as f64 / RATE as f64;
const KEYS: usize = 88;
type Row = [f32; KEYS];

pub fn transcribe(root: &Path, x: &[f32], progress: impl Fn(u32)) -> Result<Vec<Note>> {
    let mut net = Session::builder()?
        .with_intra_threads(4)?
        .commit_from_file(root.join("nmp.onnx"))?;
    let mut frames = Vec::new();
    let mut attacks = Vec::new();
    for offset in (0..x.len()).step_by(HOP) {
        let mut buf = vec![0f32; WINDOW];
        let start = offset.saturating_sub(EDGE * 256);
        let pad = (EDGE * 256).saturating_sub(offset);
        let count = (WINDOW - pad).min(x.len() - start);
        buf[pad..pad + count].copy_from_slice(&x[start..start + count]);
        let result = net.run(ort::inputs![Tensor::from_array(([1, WINDOW, 1], buf))?])?;
        for (name, rows) in [
            ("StatefulPartitionedCall:1", &mut frames),
            ("StatefulPartitionedCall:2", &mut attacks),
        ] {
            let (shape, y) = result[name].try_extract_tensor::<f32>()?;
            ensure!(
                **shape == [1, FRAMES as i64, KEYS as i64],
                "Unexpected Basic Pitch output"
            );
            for frame in y.chunks_exact(KEYS).skip(EDGE).take(FRAMES - 2 * EDGE) {
                let row: Row = frame.try_into()?;
                rows.push(row);
            }
        }
        progress(((offset + HOP).min(x.len()) * 98 / x.len()) as u32);
    }
    Ok(decode(&frames, &attacks, x.len() as f64 / RATE as f64))
}

fn decode(frames: &[Row], attacks: &[Row], duration: f64) -> Vec<Note> {
    let mut notes = vec![];
    for k in 0..KEYS {
        let mut start = None;
        let mut last = 0;
        for i in 0..=frames.len() {
            let active = i < frames.len() && frames[i][k] >= 0.30;
            let onset = active
                && attacks[i][k] >= 0.50
                && (i == 0 || attacks[i][k] > attacks[i - 1][k])
                && (i + 1 == frames.len() || attacks[i][k] >= attacks[i + 1][k]);
            if let Some(first) = start {
                // Bridge brief confidence dips but allow repeated strikes on the same key.
                if i == frames.len() || i - last > 7 || (onset && i - first >= 9) {
                    let end = last + 1;
                    let from = first as f64 * STEP;
                    let to = (end as f64 * STEP).min(duration);
                    if to - from >= 0.10 {
                        let energy = frames[first..end]
                            .iter()
                            .map(|row: &Row| row[k])
                            .sum::<f32>()
                            / (end - first) as f32;
                        notes.push(Note {
                            start_seconds: from,
                            end_seconds: to,
                            pitch: (k + 21) as f32,
                            velocity: Some((energy * 127.).round().clamp(1., 127.) as u8),
                        });
                    }
                    start = None;
                }
            }
            if active {
                if start.is_none() && (onset || frames[i][k] >= 0.53) {
                    start = Some(i);
                }
                last = i;
            }
        }
    }
    notes.sort_by(|a, b| a.start_seconds.total_cmp(&b.start_seconds));
    notes
}

#[cfg(test)]
#[test]
fn chord_and_restrike() {
    let mut frames = vec![[0.; KEYS]; 200];
    let mut attacks = frames.clone();
    for key in [39, 43, 46] {
        attacks[0][key] = 0.9;
        for row in &mut frames {
            row[key] = 0.7;
        }
    }
    attacks[142][39] = 0.9;
    frames[100][43] = 0.;
    let notes = decode(&frames, &attacks, 2.2);
    assert_eq!(notes.len(), 4);
    assert_eq!(notes[0].end_seconds, notes[3].start_seconds);
    assert_eq!(notes[1].end_seconds, 2.2);
}
