use super::*;
#[test]
fn voice_suggestions_are_sidecar_only_and_skip_drums() {
    let root = tempfile::tempdir().unwrap();
    let notes = [output::Note {
        start_seconds: 0.,
        end_seconds: 0.5,
        pitch: 60.,
        velocity: Some(80),
    }];
    for model in &MODELS {
        let result = output::publish(root.path(), model.id, model, 120., &notes).unwrap();
        let data = std::fs::read(result["notes_path"].as_str().unwrap()).unwrap();
        let doc: Value = serde_json::from_slice(&data).unwrap();
        let drums = matches!(model.engine, Engine::OafDrums);
        assert_eq!(doc["notes"][0]["voice_hint"].is_object(), !drums);
        assert_eq!(doc["channel"], if drums { 10 } else { 1 });
        let midi = std::fs::read(result["midi_path"].as_str().unwrap()).unwrap();
        let parsed = midly::Smf::parse(&midi).unwrap();
        assert_eq!(parsed.tracks.len(), 1);
        assert_eq!(parsed.tracks[0].len(), 4);
    }
}

fn manager(root: PathBuf) -> Models {
    Models {
        config: root.join("config.json"),
        data: Arc::new(Mutex::new(Data { root, jobs: vec![] })),
    }
}
#[test]
fn no_implicit_download() {
    let m = manager(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
    for request in [
        json!({"action":"transcribe","model":"game-medium","path":"x.wav"}),
        json!({"action":"download","model":"../game"}),
        json!({"action":"status","job_id":"unknown"}),
    ] {
        assert!(m
            .dispatch(serde_json::from_value(request).unwrap())
            .is_err());
    }
    assert!(!m.data.lock().unwrap().root.exists());
}
#[test]
#[ignore = "requires a dedicated model directory and a local singing recording"]
fn native_game() {
    let root = PathBuf::from(std::env::var_os("GAME_TEST_ROOT").unwrap());
    let path = PathBuf::from(std::env::var_os("GAME_TEST_AUDIO").unwrap());
    let m = manager(root);
    let call = |v| m.dispatch(serde_json::from_value(v).unwrap()).unwrap();
    for action in ["download", "transcribe"] {
        let req = json!({"action":action,"model":"game-medium","path":path,"bpm":75});
        let receipt = call(req.clone());
        if receipt["state"] == "ready" {
            continue;
        }
        if action == "download" {
            assert_eq!(call(req)["id"], receipt["id"])
        }
        let mut last = 0;
        loop {
            std::thread::sleep(Duration::from_millis(500));
            let s = call(json!({"action":"status","job_id":receipt["id"]}));
            if s["state"] != "running" {
                println!("{s}");
                assert_eq!(s["state"], "complete");
                if action == "transcribe" {
                    let bytes = fs::read(s["result"]["midi_path"].as_str().unwrap()).unwrap();
                    let midi = midly::Smf::parse(&bytes).unwrap();
                    assert_eq!(
                        midi.tracks[0].len(),
                        2 + 2 * s["result"]["note_count"].as_u64().unwrap() as usize
                    );
                }
                break;
            }
            let p = s["progress"].as_u64().unwrap();
            if p >= last + 10 {
                println!("{action} {p}%");
                last = p;
            }
        }
    }
}
use std::time::Duration;

#[test]
fn midi_preserves_chord_and_retrigger() {
    use midly::{MidiMessage, TrackEventKind};
    let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    let notes = [(60, 0., 1.), (64, 0., 2.), (67, 0., 1.5), (60, 1., 2.)].map(
        |(key, start_seconds, end_seconds)| output::Note {
            start_seconds,
            end_seconds,
            pitch: key as f32,
            velocity: Some(90),
        },
    );
    let model = MODELS.iter().find(|m| m.id == "basic-pitch").unwrap();
    let v = output::publish(&root, "test", model, 120., &notes).unwrap();
    let bytes = fs::read(v["midi_path"].as_str().unwrap()).unwrap();
    fs::remove_dir_all(root).unwrap();
    let midi = midly::Smf::parse(&bytes).unwrap();
    let mut tick = 0;
    let mut events = vec![];
    for event in &midi.tracks[0] {
        tick += event.delta.as_int();
        if let TrackEventKind::Midi { message, .. } = event.kind {
            match message {
                MidiMessage::NoteOn { key, vel } => events.push((tick, key.as_int(), vel.as_int())),
                MidiMessage::NoteOff { key, .. } => events.push((tick, key.as_int(), 0)),
                _ => unreachable!(),
            }
        }
    }
    assert_eq!(
        events,
        [
            (0, 60, 90),
            (0, 64, 90),
            (0, 67, 90),
            (960, 60, 0),
            (960, 60, 90),
            (1440, 67, 0),
            (1920, 60, 0),
            (1920, 64, 0)
        ]
    );
}
