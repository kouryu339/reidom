use crate::conversation_store::write_atomic;
use reidom_host::updates;
use updates::portable::{self, Edition};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

#[derive(Default)]
pub struct Checks(Arc<Mutex<Option<String>>>);

#[tauri::command]
pub fn portable_status(window: tauri::Window) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("Main window only".into());
    }
    Ok(portable::status(Edition::Desktop, &window.app_handle().package_info().version.to_string()))
}

#[tauri::command]
pub async fn prepare_update(
    window: tauri::Window,
    checks: tauri::State<'_, Checks>,
    target: String,
) -> Result<String, String> {
    if window.label() != "main" {
        return Err("Main window only".into());
    }
    let current = window.app_handle().package_info().version.to_string();
    let lock = checks.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut ready = lock.try_lock().map_err(|_| "Update already running")?;
        let version = (target != "rollback").then_some(target.as_str());
        let installed = portable::apply(Edition::Desktop, &current, version).map_err(|e| format!("{e:#}"))?;
        *ready = Some(installed.clone());
        Ok(installed)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn restart_update(window: tauri::Window, checks: tauri::State<'_, Checks>) -> Result<(), String> {
    if window.label() != "main" { return Err("Main window only".into()); }
    if window.get_webview_window("practice").is_some() {
        return Err("Close the practice room first".into());
    }
    let lock = checks.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let ready = lock.try_lock().map_err(|_| "Update already running")?;
        let target = ready.as_deref().ok_or("No update prepared")?;
        crate::restart::schedule(target, || window.destroy()).map_err(|e| format!("{e:#}"))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn open_releases(window: tauri::Window) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the main window can open releases".into());
    }
    // Never launch a URL supplied by the webview, the cache or the network.
    let opener = if cfg!(windows) {
        "explorer.exe"
    } else if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    tauri::async_runtime::spawn_blocking(move || {
        std::process::Command::new(opener)
            .arg(updates::RELEASES)
            .status()
            .map_err(|e| e.to_string())?;
        Ok(())
    }).await.map_err(|e| e.to_string())?
}

pub fn status_path(root: &Path) -> PathBuf {
    root.join("integrations").join("update-status.json")
}

fn fresh(report: &Value, current: &str, now: u64) -> bool {
    report["current"] == current
        && report["latest"].is_string()
        && report["update_available"].is_boolean()
        && report["prerelease"].is_boolean()
        && report["release_url"]
            .as_str()
            .is_some_and(|url| url.starts_with(&format!("{}/tag/", updates::RELEASES)))
        && report["checked_at"]
            .as_u64()
            .and_then(|at| now.checked_sub(at))
            .is_some_and(|age| age < 86400)
}

#[tauri::command]
pub async fn check_update(
    window: tauri::Window,
    checks: tauri::State<'_, Checks>,
    manual: bool,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("Only the main window can check releases".into());
    }
    let path = status_path(&window.path().app_data_dir().map_err(|e| e.to_string())?);
    let current = window.app_handle().package_info().version.to_string();
    let lock = checks.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock
            .try_lock()
            .map_err(|_| "Update check already running".to_string())?;
        if !manual {
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|e| e.to_string())?
                .as_secs();
            if let Some(cached) = fs::read(&path)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            {
                if fresh(&cached, &current, now) {
                    return Ok(cached);
                }
            }
        }
        let result = updates::check(&current)?;
        if let Err(error) = write_atomic(&path, &result) {
            eprintln!("Could not cache release check: {error}");
        }
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn update_cache_expires_on_day_or_version_change() {
        let report = serde_json::json!({"current":"0.1.0","latest":"0.2.0","update_available":true,
            "checked_at":100,"prerelease":false,"release_url":format!("{}/tag/v0.2.0",updates::RELEASES)});
        assert!(fresh(&report, "0.1.0", 86499));
        assert!(!fresh(&report, "0.1.0", 86500));
        assert!(!fresh(&report, "0.1.0", 99));
        assert!(!fresh(&report, "0.2.0", 101));
    }
}
