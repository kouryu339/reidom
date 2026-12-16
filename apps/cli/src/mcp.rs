//! Standalone, single-workspace stdio host. Only the adapter owns stdout.
use reidom_host::{local_models::Models, EngineState};
use serde_json::json;
use std::{env, fs, net::TcpListener, path::PathBuf, process::Command};
use uuid::Uuid;

fn data_dir(var: &str) -> Option<PathBuf> {
    env::var_os(var).map(|p| PathBuf::from(p).join("ai.reidom.console"))
}

// Set before creating threads or starting JUCE, including for offline file renders.
pub fn configure_sources() {
    for (key, base, sub) in [
        ("REIDOM_SOUND_PACK_DIR", "LOCALAPPDATA", "sound-packs"),
        (
            "REIDOM_SOUND_PACK_LOCATION",
            "APPDATA",
            "private/sound-packs-location.json",
        ),
    ] {
        if let Some(dir) = data_dir(base).filter(|_| env::var_os(key).is_none()) {
            env::set_var(key, dir.join(sub));
        }
    }
}

fn token() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

pub fn run(args: &[String]) -> Result<(), String> {
    let workspace = match args {
        [] => env::var_os("REIDOM_MCP_WORKSPACE")
            .map(PathBuf::from)
            .or_else(|| data_dir("LOCALAPPDATA").map(|p| p.join("headless")))
            .ok_or("Specify --workspace DIRECTORY")?,
        [flag, dir] if flag == "--workspace" && !dir.trim().is_empty() => PathBuf::from(dir),
        _ => return Err("Usage: reidom mcp [--workspace DIRECTORY]".into()),
    };
    if workspace.as_os_str().is_empty() {
        return Err("Empty workspace".into());
    }
    let exe = env::current_exe().map_err(|e| e.to_string())?;
    let root = crate::resource_root()?;
    let adapter = env::var_os("REIDOM_MIDI_TOOL_PATH").map(PathBuf::from).unwrap_or_else(|| {
        let bundled = exe.with_file_name("reidom-midi-tools.exe");
        if bundled.is_file() { bundled } else {
            root.join("apps/studio-web/src-tauri/binaries/reidom-midi-tools-x86_64-pc-windows-msvc.exe")
        }
    });
    if !adapter.is_file() || !adapter.is_absolute() {
        return Err("Missing reidom-midi-tools.exe. Install the complete CLI package.".into());
    }
    let workspace = std::path::absolute(workspace).map_err(|e| e.to_string())?;
    fs::create_dir_all(&workspace).map_err(|e| e.to_string())?;
    let canonical = workspace.canonicalize().map_err(|e| e.to_string())?;
    if let Some(desktop) = data_dir("APPDATA").and_then(|d| d.join("projects").canonicalize().ok()) {
        if canonical.starts_with(desktop) {
            return Err("Choose a workspace outside the Desktop project library".into());
        }
    }
    for dir in ["ai", "library", "exports"] {
        let sub = workspace.join(dir);
        fs::create_dir_all(&sub).map_err(|e| format!("Workspace {dir}: {e}"))?;
        if sub.canonicalize().map_err(|e| e.to_string())? != canonical.join(dir) {
            return Err(format!("Unexpected workspace link: {dir}"));
        }
    }
    let lock = fs::File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .open(workspace.join(".mcp.lock"))
        .map_err(|e| e.to_string())?;
    lock.try_lock()
        .map_err(|e| format!("Cannot lock MCP workspace {}: {e}", workspace.display()))?;
    let documents = workspace.join("ai");
    let grant = token();
    let engine_token = token();
    env::set_var("REIDOM_DOCUMENT_DIR", &documents);
    env::set_var("REIDOM_LIBRARY_DIR", workspace.join("library"));
    env::set_var("REIDOM_MCP_TOKEN", &grant);
    env::remove_var("REIDOM_MODELS_ENDPOINT");
    let port = TcpListener::bind("127.0.0.1:0")
        .and_then(|l| l.local_addr())
        .map_err(|e| e.to_string())?
        .port();
    let mut engine = EngineState::headless(&root, engine_token.clone(), port);
    let status = engine.status();
    if status["healthy"] != true {
        return Err(status["diagnostic"].to_string());
    }
    engine.call(json!({"method":"document.publish"}))?;
    engine.call(json!({"method":"document.library","action":"index"}))?;
    fs::write(
        documents.join("editing-guide.json"),
        include_str!("../../../contracts/project-editing-guide.v1.json"),
    )
    .map_err(|e| e.to_string())?;
    let _models = Models::new(
        &data_dir("APPDATA").unwrap_or_else(|| workspace.clone()),
        data_dir("LOCALAPPDATA")
            .unwrap_or_else(|| workspace.clone())
            .join("models"),
        grant,
    )
    .map_err(|e| e.to_string())?;
    if env::var_os("REIDOM_MODELS_ENDPOINT").is_none() {
        return Err("Local model bridge did not start".into());
    }
    let exit = Command::new(adapter)
        .arg("--headless-mcp")
        .env("REIDOM_ENGINE_ENDPOINT", engine.address().to_string())
        .env("REIDOM_ENGINE_TOKEN", engine_token)
        .env("REIDOM_PARENT_PID", std::process::id().to_string())
        .env("REIDOM_CLI_EXE", exe)
        .env("REIDOM_CLI_VERSION", env!("CARGO_PKG_VERSION"))
        .status()
        .map_err(|e| format!("Start MCP adapter: {e}"))?;
    if !exit.success() {
        return Err(format!("MCP adapter exited: {exit}"));
    }
    Ok(())
}
