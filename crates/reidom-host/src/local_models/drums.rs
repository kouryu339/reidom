use super::{audio::RATE, output::Note};
use anyhow::{ensure, Result};
use ort::{session::Session, value::Tensor};
use std::path::Path;

// Magenta E-GMD checkpoint 569400, thebluescreen ONNX output order.
const KEYS: [u8; 8] = [36, 38, 48, 42, 51, 53, 49, 75];
const HOP: usize = RATE / 100;
const BLOCK: usize = 20 * RATE;
const CONTEXT: usize = 2 * RATE;
type Frame = [f32; KEYS.len()];

pub fn transcribe(root: &Path, x: &[f32], progress: impl Fn(u32)) -> Result<Vec<Note>> {
    let mut net = Session::builder()?
        .with_intra_threads(4)?
        .commit_from_file(root.join("oaf_drums.onnx"))?;
    let mut frames = Vec::with_capacity(x.len().div_ceil(HOP));
    for offset in (0..x.len()).step_by(BLOCK) {
        let end = (offset + BLOCK).min(x.len());
        let left = offset.saturating_sub(CONTEXT);
        let right = (end + CONTEXT).min(x.len());
        let pcm: Vec<f32> = x[left..right].iter().map(|s| s.clamp(-1., 1.)).collect();
        let input = Tensor::from_array(([1, pcm.len()], pcm))?;
        let result = net.run(ort::inputs![input])?;
        let (shape, p) = result["onset_probs"].try_extract_tensor::<f32>()?;
        let (vshape, v) = result["velocity"].try_extract_tensor::<f32>()?;
        ensure!(
            **shape == [1, ((right - left) / HOP + 1) as i64, KEYS.len() as i64]
                && **shape == **vshape,
            "Unexpected OaF Drums output"
        );
        // Keep only the center; peak detection runs once across all seams.
        for i in (offset - left) / HOP..(end - left).div_ceil(HOP) {
            let start = i * KEYS.len();
            let row = start..start + KEYS.len();
            frames.push((p[row.clone()].try_into()?, v[row].try_into()?));
        }
        progress((end * 98 / x.len()) as u32);
    }
    Ok(decode(&frames, x.len() as f64 / RATE as f64))
}

fn decode(frames: &[(Frame, Frame)], duration: f64) -> Vec<Note> {
    let mut notes: Vec<Note> = Vec::new();
    let mut last: [Option<usize>; KEYS.len()] = [None; KEYS.len()];
    for (i, (scores, velocities)) in frames.iter().enumerate() {
        for (k, &pitch) in KEYS.iter().enumerate() {
            let score = scores[k];
            // Keep the first maximum on a plateau, not every positive frame.
            if !score.is_finite()
                || score <= 0.5
                || (i > 0 && frames[i - 1].0[k] >= score)
                || (i + 1 < frames.len() && frames[i + 1].0[k] > score)
            {
                continue;
            }
            let start = i as f64 / 100.;
            if let Some(prev) = last[k] {
                notes[prev].end_seconds = notes[prev].end_seconds.min(start);
            }
            last[k] = Some(notes.len());
            // The model predicts attacks, not offsets. Allow sampled cymbals to ring.
            let gate = match pitch {
                49 => 1.6,
                51 | 53 => 0.75,
                42 | 75 => 0.12,
                _ => 0.35,
            };
            notes.push(Note {
                start_seconds: start,
                end_seconds: (start + gate).min(duration),
                pitch: pitch.into(),
                velocity: Some(((velocities[k].clamp(0., 1.) * 127.) as u8).max(1)),
            });
        }
    }
    notes
}

#[test]
fn simultaneous_hits_plateau_and_flam() {
    let mut frames = vec![([0.; 8], [0.8; 8]); 5];
    frames[0].0[0] = 0.9;
    frames[0].0[1] = 0.7;
    frames[1].0[1] = 0.7;
    frames[3].0[1] = 0.95;
    frames[3].1[1] = 0.4;
    let hits = decode(&frames, 0.05);
    assert_eq!(hits.len(), 3);
    assert_eq!((hits[0].pitch, hits[1].pitch), (36., 38.));
    assert_eq!(hits[1].end_seconds, hits[2].start_seconds);
    assert_eq!(hits[2].end_seconds, 0.05);
    assert!(hits[2].velocity < hits[1].velocity);
}
