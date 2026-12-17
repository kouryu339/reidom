use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    ffi::OsString,
    fs::File,
    io::Read,
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};

// Only the original process arguments confer access. A WebView refresh must
// not import a second copy or replace the user's current work.
#[tauri::command]
pub async fn take_launch_target(window: tauri::Window) -> Result<Value, String> {
    static TAKEN: AtomicBool = AtomicBool::new(false);
    if window.label() != "main" {
        return Err("Main window only".into());
    }
    if TAKEN.swap(true, Ordering::AcqRel) {
        return Ok(Value::Null);
    }
    tauri::async_runtime::spawn_blocking(|| read_target(std::env::args_os().skip(1)))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{e:#}"))
}

fn read_target(mut args: impl Iterator<Item = OsString>) -> Result<Value> {
    let mut file = None;
    let mut expect_midi = None;
    let mut name = None;
    let mut id = None;
    while let Some(arg) = args.next() {
        match arg.to_str() {
            Some("--install-orbit") => continue,
            Some("--name") if name.is_none() => {
                let value = args.next().context("Missing --name")?;
                let text = value.to_str().context("Invalid name")?.trim();
                ensure!(
                    !text.is_empty() && text.chars().count() <= 120,
                    "Invalid MIDI project name"
                );
                name = Some(text.to_owned());
            }
            Some("--project-id") if id.is_none() => {
                let value = args.next().context("Missing project ID")?;
                id = Some(
                    value
                        .into_string()
                        .map_err(|_| anyhow::anyhow!("Invalid project ID"))?,
                );
            }
            Some("--midi" | "--project") if file.is_none() => {
                expect_midi = Some(arg == "--midi");
                file = Some(PathBuf::from(args.next().context("Missing file")?));
            }
            Some(flag) if flag.starts_with('-') => bail!("Unexpected option: {flag}"),
            _ if file.is_none() => file = Some(PathBuf::from(arg)),
            _ => bail!("Open one project at a time"),
        }
    }
    if let Some(id) = id {
        ensure!(
            !id.trim().is_empty() && file.is_none() && name.is_none(),
            "Use --project-id alone"
        );
        return Ok(json!({"id":id}));
    }
    let Some(path) = file else {
        ensure!(name.is_none(), "--name requires a MIDI file");
        return Ok(Value::Null);
    };
    let ext = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    let limit = match ext.as_str() {
        "mid" | "midi" if expect_midi != Some(false) => 8 << 20,
        "reidom" if name.is_none() && expect_midi != Some(true) => 32 << 20,
        _ => bail!("Expected .mid or .midi [--name TITLE], or .reidom"),
    };
    ensure!(path.is_file(), "Not a file: {}", path.display());
    let mut bytes = Vec::new();
    File::open(&path)?.take(limit + 1).read_to_end(&mut bytes)?;
    ensure!(
        !bytes.is_empty() && bytes.len() as u64 <= limit,
        "Empty or oversized file"
    );
    if ext == "reidom" {
        let mut doc: Value =
            serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes))?;
        let project = doc.get_mut("project").map(Value::take).unwrap_or(doc);
        return Ok(json!({"project":project}));
    }
    ensure!(bytes.starts_with(b"MThd"), "Invalid MIDI header");
    let title = name.unwrap_or_else(|| {
        path.file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    });
    Ok(json!({"file_name":title,"data_base64":STANDARD.encode(bytes)}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn launch_options() {
        let parse = |args: &[&str]| read_target(args.iter().map(OsString::from));
        assert!(parse(&[]).unwrap().is_null());
        assert_eq!(parse(&["--project-id", "one"]).unwrap()["id"], "one");
        assert!(parse(&["--name", "No input"]).is_err());
        assert!(parse(&["--project-id", "one", "file.mid"]).is_err());
        assert!(parse(&["one.mid", "two.mid"]).is_err());
        assert!(parse(&["bad.txt"]).is_err());
        let path = std::env::temp_dir().join(format!("Reidom 旋律 {}.MID", std::process::id()));
        let mid = path.to_str().unwrap();
        std::fs::write(&path, b"MThd").unwrap();
        let named = parse(&["--midi", mid, "--name", "晚风 练习"]).unwrap();
        assert_eq!(named["file_name"], "晚风 练习");
        assert_eq!(parse(&[mid]).unwrap()["file_name"], path.file_stem().unwrap().to_str().unwrap());
        assert!(parse(&["--project", mid]).is_err());
        std::fs::remove_file(&path).unwrap();
        let project = path.with_extension("reidom");
        let file = project.to_str().unwrap();
        for doc in [json!({"project":{"id":"one"}}), json!({"id":"one"})] {
            std::fs::write(&project, doc.to_string()).unwrap();
            assert_eq!(parse(&["--project", file]).unwrap()["project"]["id"], "one");
            assert!(parse(&["--midi", file]).is_err());
        }
        std::fs::remove_file(project).unwrap();
    }
}
