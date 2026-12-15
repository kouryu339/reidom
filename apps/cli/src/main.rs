mod server;
mod session;
use base64::Engine;
use serde_json::{json, Value};
use session::{write_new, Session};
use std::{env, fs, path::Path, time::Duration};

const HELP: &str = "reidom create FILE [NAME] [BPM] | demo FILE
reidom inspect FILE | snapshot FILE
reidom apply FILE COMMAND.json OUTPUT.reidom
reidom render FILE OUTPUT.wav | midi FILE OUTPUT.mid
reidom serve FILE [--write] [--offline]
reidom export-web FILE OUTPUT.html";
fn main() {
    if let Err(e) = run() {
        eprintln!("{e}");
        std::process::exit(1);
    }
}
fn run() -> Result<(), String> {
    let args: Vec<_> = env::args().skip(1).collect();
    let op = args.first().map(String::as_str).unwrap_or("--help");
    if matches!(op, "--help" | "-h") {
        println!("{HELP}");
        return Ok(());
    }
    let path = Path::new(args.get(1).ok_or(HELP)?);
    let mut host = Session::new(op != "serve" || args.iter().any(|s| s == "--offline"))?;
    if matches!(op, "create" | "demo") {
        let bpm = args
            .get(3)
            .map_or(Ok(120.), |s| s.parse::<f64>())
            .map_err(|_| "Invalid BPM")?;
        if !(20.0..=300.0).contains(&bpm) {
            return Err("BPM must be 20..300".into());
        }
        host.engine.call(if op=="demo"{json!({"method":"project.demo","source":"restore"})}else{json!({"method":"project.new","name":args.get(2).map_or("Untitled",String::as_str),"tempo":bpm})})?;
        return write_new(path, &host.export()?);
    }
    host.load(path, op == "serve" && args.iter().any(|s| s == "--write"))?;
    let output = |i: usize| args.get(i).map(Path::new).ok_or(HELP);
    match op {
        "inspect" | "snapshot" => println!(
            "{}",
            host.engine
                .call(json!({"method":if op=="inspect"{"document.get"}else{"snapshot.get"}}))?
        ),
        "serve" => return server::serve(host),
        "apply" => {
            let mut command: Value =
                serde_json::from_slice(&fs::read(output(2)?).map_err(|e| e.to_string())?)
                    .map_err(|e| e.to_string())?;
            if !command.is_object() || !command["type"].is_string() {
                return Err("Expected {type,payload}".into());
            }
            let snap = host
                .engine
                .call(json!({"method":"edit.mode","mode":"manual","source":"user"}))?;
            let p = &snap["ui_snapshot"]["project"];
            command["schema"] = json!("reidom-command/v2");
            command["source"] = json!("user");
            for key in [
                "project_id",
                "base_revision",
                "edit_epoch",
                "command_id",
                "idempotency_key",
            ] {
                if command.get(key).is_none() {
                    command[key] = match key {
                        "project_id" => p[key].clone(),
                        "base_revision" => p["revision"].clone(),
                        "edit_epoch" => p["editing"][key].clone(),
                        _ => json!(uuid::Uuid::new_v4().to_string()),
                    };
                }
            }
            host.engine
                .call(json!({"method":"command.apply","command":command}))?;
            write_new(output(3)?, &host.export()?)?;
        }
        "midi" => {
            let exported = host.engine.call(json!({"method":"project.export_midi"}))?;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(exported["data_base64"].as_str().ok_or("Missing MIDI")?)
                .map_err(|e| e.to_string())?;
            write_new(output(2)?, &bytes)?;
        }
        "render" => {
            let out = output(2)?;
            let dir = tempfile::tempdir_in(session::parent(out)).map_err(|e| e.to_string())?;
            let wav = std::path::absolute(dir.path().join("mix.wav")).map_err(|e| e.to_string())?;
            let mut status = host
                .engine
                .call(json!({"method":"project.render_wav","output_path":wav}))?;
            while status["complete"] != true {
                std::thread::sleep(Duration::from_millis(120));
                status = host
                    .engine
                    .call(json!({"method":"render.status","job_id":status["job_id"]}))?;
            }
            if status["success"] != true {
                return Err(status["error"].to_string());
            }
            fs::hard_link(wav, out).map_err(|e| e.to_string())?;
        }
        "export-web" => {
            let snapshot = host.engine.call(json!({"method":"snapshot.get"}))?;
            let data = serde_json::to_string(&snapshot["ui_snapshot"]["project"])
                .map_err(|e| e.to_string())?
                .replace('<', "\\u003c");
            let js = include_str!("../../studio-web/src/host/viewer.js");
            let html=format!("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>Reidom</title><main></main><script type=module>{js}\ncreateViewer(document.querySelector('main'),{data})</script>");
            write_new(output(2)?, html.as_bytes())?;
        }
        _ => return Err(HELP.into()),
    }
    Ok(())
}
