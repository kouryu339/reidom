#[derive(serde::Serialize, Debug)]
pub struct Note {
    pub start_seconds: f64,
    pub end_seconds: f64,
    pub pitch: f32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub velocity: Option<u8>,
}
use anyhow::Result;
use midly::{
    Format, Header, MetaMessage,
    MidiMessage::{NoteOff, NoteOn},
    Smf, Timing, TrackEvent,
    TrackEventKind::{Meta, Midi},
};
use serde_json::{json, Value};
use std::{fs, path::Path};

use super::catalog::{Engine, Model};

pub fn publish(root: &Path, id: &str, model: &Model, bpm: f64, notes: &[Note]) -> Result<Value> {
    let drums = matches!(model.engine, Engine::OafDrums);
    let channel: u8 = if drums { 10 } else { 1 };
    let mut midi = Smf::new(Header::new(
        Format::SingleTrack,
        Timing::Metrical(480.into()),
    ));
    let tempo = (60_000_000. / bpm).round() as u32;
    let mut track = vec![TrackEvent {
        delta: 0.into(),
        kind: Meta(MetaMessage::Tempo(tempo.into())),
    }];
    let tick = |s: f64| (s * 480_000_000. / tempo as f64).round() as u32;
    let mut events = Vec::with_capacity(notes.len() * 2);
    for note in notes {
        let start = tick(note.start_seconds);
        let end = tick(note.end_seconds).max(start + 1);
        let pitch = note.pitch.round().clamp(0., 127.) as u8;
        events.push((start, note.velocity.unwrap_or(82), pitch));
        events.push((end, 0, pitch));
    }
    // Zero velocity sorts note-offs before retriggers on the same tick.
    events.sort_unstable();
    let mut pos = 0;
    for (time, velocity, pitch) in events {
        let key = pitch.into();
        track.push(TrackEvent {
            delta: (time - pos).into(),
            kind: Midi {
                channel: (channel - 1).into(),
                message: if velocity == 0 {
                    NoteOff { key, vel: 0.into() }
                } else {
                    NoteOn {
                        key,
                        vel: velocity.into(),
                    }
                },
            },
        });
        pos = time;
    }
    track.push(TrackEvent {
        delta: 0.into(),
        kind: Meta(MetaMessage::EndOfTrack),
    });
    midi.tracks.push(track);
    let dir = root.join("transcriptions").join(id);
    fs::create_dir_all(&dir)?;
    let mid = dir.join(if drums { "drums.mid" } else { "melody.mid" });
    let data = dir.join("notes.json");
    let mut export = json!({"model":model.id,"bpm":bpm,"channel":channel,"notes":notes});
    if !drums {
        let hints = super::voices::analyse(notes, bpm);
        for (item, hint) in export["notes"].as_array_mut().unwrap().iter_mut().zip(hints) {
            if let Some(hint) = hint {
                item["voice_hint"] = serde_json::to_value(hint)?;
            }
        }
    }
    fs::write(&data, serde_json::to_vec(&export)?)?;
    midi.save(&mid)?;
    Ok(json!({"midi_path":mid,"notes_path":data,"note_count":notes.len(),"bpm":bpm}))
}
