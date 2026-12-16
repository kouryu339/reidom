use super::audio::RATE;
use super::output::Note;
use anyhow::{ensure, Result};
use ort::{session::Session, value::Tensor};
use std::path::Path;

struct Game {
    encoder: Session,
    segmenter: Session,
    convert: Session,
    estimator: Session,
}
impl Game {
    fn load(root: &Path) -> Result<Self> {
        let open = |name: &str| {
            Session::builder()?
                .with_intra_threads(4)?
                .commit_from_file(root.join(format!("{name}.onnx")))
        };
        Ok(Self {
            encoder: open("encoder")?,
            segmenter: open("segmenter")?,
            convert: open("bd2dur")?,
            estimator: open("estimator")?,
        })
    }
    fn chunk(&mut self, x: &[f32], lang: i64) -> Result<Vec<Note>> {
        let enc = self.encoder.run(ort::inputs![
        "waveform"=>Tensor::from_array(([1,x.len()],x.to_vec()))?,
        "duration"=>Tensor::from_array(([1],vec![x.len() as f32/RATE as f32]))?
        ])?;
        let mask = &enc["maskT"];
        let len = mask.try_extract_tensor::<bool>()?.1.len();
        let known = Tensor::from_array(([1, len], vec![false; len]))?;
        let mut prev = Tensor::from_array(([1, len], vec![false; len]))?;
        for step in 0..8 {
            let out = self.segmenter.run(ort::inputs![
            "x_seg"=>&enc["x_seg"],"language"=>Tensor::from_array(([1],vec![lang]))?,
            "known_boundaries"=>&known,"prev_boundaries"=>&prev,
            "t"=>Tensor::from_array(([1],vec![step as f32/8.]))?,
            "maskT"=>mask,"threshold"=>Tensor::from_array(((),vec![0.2f32]))?,
            "radius"=>Tensor::from_array(((),vec![2i64]))?
            ])?;
            let next = out["boundaries"].try_extract_tensor::<bool>()?.1.to_vec();
            drop(out);
            prev = Tensor::from_array(([1, len], next))?;
        }
        let regions = self
            .convert
            .run(ort::inputs!["boundaries"=>&prev,"maskT"=>mask])?;
        let out=self.estimator.run(ort::inputs!["x_est"=>&enc["x_est"],"boundaries"=>&prev,"maskT"=>mask,"maskN"=>&regions["maskN"],"threshold"=>Tensor::from_array(((),vec![0.2f32]))?])?;
        let pitches = out["scores"].try_extract_tensor::<f32>()?.1;
        let flags = out["presence"].try_extract_tensor::<bool>()?.1;
        let mut start = 0.;
        let mut notes = Vec::new();
        for (i, d) in regions["durations"]
            .try_extract_tensor::<f32>()?
            .1
            .iter()
            .enumerate()
        {
            let end = start + f64::from(*d);
            if flags[i] && pitches[i] > 0. && end > start {
                notes.push(Note {
                    start_seconds: start,
                    end_seconds: end,
                    pitch: pitches[i],
                    velocity: None,
                });
            }
            start = end;
        }
        Ok(notes)
    }
}
pub fn transcribe(
    root: &Path,
    x: &[f32],
    language: &str,
    progress: impl Fn(u32),
) -> Result<Vec<Note>> {
    let cfg: serde_json::Value = serde_json::from_slice(&std::fs::read(root.join("config.json"))?)?;
    let lang = cfg["languages"][language]
        .as_i64()
        .ok_or_else(|| anyhow::anyhow!("Unsupported language"))?;
    let mut game = Game::load(root)?;
    let mut result: Vec<Note> = Vec::new();
    // Look ahead and behind at cuts. Split in a nearby quiet region when possible.
    let mut left = 0;
    while left < x.len() {
        let right = if x.len() - left <= 21 * RATE {
            x.len()
        } else {
            let base = left + 16 * RATE;
            base + x[base..base + 4 * RATE]
                .chunks(RATE / 20)
                .enumerate()
                .min_by(|(_, a), (_, b)| {
                    let energy = |s: &[f32]| s.iter().map(|v| v * v).sum::<f32>();
                    energy(a).total_cmp(&energy(b))
                })
                .unwrap()
                .0
                * (RATE / 20)
        };
        let from = left.saturating_sub(2 * RATE);
        for mut note in game.chunk(&x[from..(right + 2 * RATE).min(x.len())], lang)? {
            note.start_seconds += from as f64 / RATE as f64;
            note.end_seconds =
                (note.end_seconds + from as f64 / RATE as f64).min(x.len() as f64 / RATE as f64);
            if note.start_seconds < left as f64 / RATE as f64
                || note.start_seconds >= right as f64 / RATE as f64
            {
                continue;
            }
            if let Some(last) = result.last_mut() {
                if note.start_seconds - last.start_seconds < 0.06
                    && (note.pitch - last.pitch).abs() < 0.5
                {
                    last.end_seconds = last.end_seconds.max(note.end_seconds);
                    continue;
                }
                last.end_seconds = last.end_seconds.min(note.start_seconds);
            }
            result.push(note);
        }
        left = right;
        progress((left * 99 / x.len()) as u32);
    }
    ensure!(!result.is_empty(), "No singing notes detected");
    Ok(result)
}
