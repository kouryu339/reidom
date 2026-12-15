use anyhow::{ensure, Result};
use rubato::{FftFixedInOut, Resampler};
use std::{fs::File, path::Path};
use symphonia::core::{
    audio::SampleBuffer, codecs::DecoderOptions, errors::Error, io::MediaSourceStream, probe::Hint,
};

pub const RATE: usize = 44100;

pub fn decode(path: &Path, target: usize) -> Result<Vec<f32>> {
    ensure!(
        path.is_absolute() && path.is_file() && path.metadata()?.len() <= 512 * 1024 * 1024,
        "Expected local audio, max 512 MiB"
    );
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    ensure!(
        matches!(ext.as_str(), "wav" | "flac" | "mp3"),
        "Expected WAV, FLAC or MP3"
    );
    let stream = MediaSourceStream::new(Box::new(File::open(path)?), Default::default());
    let mut hint = Hint::new();
    hint.with_extension(&ext);
    let mut format = symphonia::default::get_probe()
        .format(&hint, stream, &Default::default(), &Default::default())?
        .format;
    let track = format
        .default_track()
        .ok_or_else(|| anyhow::anyhow!("No audio track"))?;
    let id = track.id;
    let rate = track.codec_params.sample_rate.unwrap_or(0) as usize;
    ensure!((8000..=192000).contains(&rate), "Unsupported sample rate");
    let mut decoder =
        symphonia::default::get_codecs().make(&track.codec_params, &DecoderOptions::default())?;
    let mut mono = Vec::new();
    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(Error::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(e.into()),
        };
        if packet.track_id() != id {
            continue;
        }
        let audio = decoder.decode(&packet)?;
        let channels = audio.spec().channels.count();
        ensure!(
            channels > 0 && audio.spec().rate as usize == rate,
            "Inconsistent audio"
        );
        let mut pcm = SampleBuffer::<f32>::new(audio.capacity() as u64, *audio.spec());
        pcm.copy_interleaved_ref(audio);
        mono.extend(
            pcm.samples()
                .chunks_exact(channels)
                .map(|frame| frame.iter().sum::<f32>() / channels as f32),
        );
        ensure!(
            mono.len() <= rate * 600 && mono.len() <= 60_000_000,
            "Maximum 10 minutes / 60M input frames"
        );
    }
    ensure!(
        mono.len() >= rate / 4 && mono.iter().all(|s| s.is_finite()),
        "Invalid or too short audio"
    );
    if rate == target {
        return Ok(mono);
    }
    let mut converter = FftFixedInOut::<f32>::new(rate, target, 4096, 1)?;
    let frames = converter.input_frames_next();
    let delay = converter.output_delay();
    let length = mono.len() * target / rate;
    let mut out = Vec::with_capacity(length + delay + 8192);
    mono.resize((mono.len().div_ceil(frames) + 1) * frames, 0.);
    for chunk in mono.chunks_exact(frames) {
        out.extend_from_slice(&converter.process(&[chunk], None)?[0]);
    }
    out.drain(..delay);
    out.truncate(length);
    Ok(out)
}
