mod disband;
mod mcp;
mod server;
mod session;
use base64::Engine;
use serde_json::{json, Value};
use session::{write_new, Session};
use std::{env, fs, path::Path, time::Duration};

const HELP: &str = "reidom --version | check-update
reidom update [--yes | --rollback]
reidom create FILE [NAME] [BPM] | demo FILE
reidom inspect FILE | snapshot FILE | review FILE [--profile TRACK_ID drums|wind|solo_string|strings|bass|pitched]...
reidom review-audio AUDIO [--reference SOLO_STEM | --backing ACCOMPANIMENT]
reidom apply FILE COMMAND.json OUTPUT.reidom
reidom render FILE OUTPUT.wav | midi FILE OUTPUT.mid
reidom serve FILE [--write] [--offline]
reidom mcp [--workspace DIRECTORY]
reidom disband-key status | set
reidom export-web FILE OUTPUT.html";
fn resource_root() -> Result<std::path::PathBuf, String> {
    if option_env!("REIDOM_UPDATE_PUBLIC_KEY").is_some() {
        return env::current_exe().map_err(|e| e.to_string())?
            .ancestors().nth(2).map(Path::to_path_buf).ok_or_else(|| "Missing install directory".into());
    }
    Ok(Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."))
}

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
    if matches!(op, "--version" | "-V" | "check-update") {
        if args.len() != 1 { return Err(HELP.into()); }
        let current = env!("CARGO_PKG_VERSION");
        if op == "check-update" {
            println!("{}", reidom_host::updates::check(current)?);
        } else {
            println!("reidom {current}");
        }
        return Ok(());
    }
    if op == "update" {
        use reidom_host::updates::{check, portable::{apply, Edition}};
        let current = env!("CARGO_PKG_VERSION");
        let flag = args.get(1).map(String::as_str);
        if args.len() > 2 || !matches!(flag, None | Some("--yes" | "--rollback")) {
            return Err(HELP.into());
        }
        let target = if flag == Some("--rollback") {
            None
        } else {
            let release = check(current)?;
            if release["update_available"] != true || release["prerelease"] != false {
                println!("No newer stable release.");
                return Ok(());
            }
            let latest = release["latest"].as_str().ok_or("Missing version")?;
            if flag.is_none() {
                println!("Install Reidom CLI {latest} for the next launch? [y/N]");
                let mut answer = String::new();
                std::io::stdin().read_line(&mut answer).map_err(|e|e.to_string())?;
                if !answer.trim().eq_ignore_ascii_case("y") { return Ok(()); }
            }
            Some(latest.to_owned())
        };
        let version = apply(Edition::Cli, current, target.as_deref()).map_err(|e|format!("{e:#}"))?;
        println!("Next launch via reidom.cmd: {version}");
        return Ok(());
    }
    if op == "disband-key" {
        return disband::run(&args[1..]);
    }
    mcp::configure_sources();
    if op == "mcp" {
        return mcp::run(&args[1..]);
    }
    let path = Path::new(args.get(1).ok_or(HELP)?);
    let mut host = Session::new(op != "serve" || args.iter().any(|s| s == "--offline"))?;
    if op == "review-audio" {
        let local = |file: &Path| -> Result<String, String> {
            std::path::absolute(file).map_err(|e| e.to_string())?
                .to_str().map(str::to_owned).ok_or_else(|| "Invalid audio path".to_owned())
        };
        let mut request = json!({"method":"document.audio_review","path":local(path)?});
        match args.len() {
            2 => (),
            4 if matches!(args[2].as_str(), "--reference" | "--backing") => {
                request[&args[2][2..]] = json!(local(Path::new(&args[3]))?);
            }
            _ => return Err(HELP.into()),
        }
        println!("{}", host.engine.call(request)?);
        return Ok(());
    }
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
        "review" => {
            let mut profiles = serde_json::Map::new();
            for flag in args[2..].chunks(3) {
                if flag.len() != 3 || flag[0] != "--profile" || flag[1].is_empty()
                    || profiles.insert(flag[1].clone(), json!(flag[2])).is_some() {
                    return Err(HELP.into());
                }
            }
            println!("{}", host.engine.call(json!({"method":"document.review","profiles":profiles}))?);
        }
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
