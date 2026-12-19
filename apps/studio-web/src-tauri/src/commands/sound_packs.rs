//! User-selected local sound files only. No network, catalog installer or agent queue.
use super::{engine::call_engine, SharedEngine};
use crate::conversation_store::write_atomic;
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

fn location(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("private/sound-packs-location.json"))
}

pub fn initialize(app: &AppHandle) -> Result<(), String> {
    std::env::set_var("REIDOM_SOUND_PACK_DIR", app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("sound-packs"));
    std::env::set_var("REIDOM_SOUND_PACK_LOCATION", location(app)?);
    Ok(())
}

#[tauri::command]
pub async fn choose_sound_packs_directory(app: AppHandle, title: String) -> Result<Option<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(selection) = app.dialog().file().set_title(title).blocking_pick_folder() else { return Ok(None); };
        let folder = selection.into_path().map_err(|e| e.to_string())?;
        if !folder.is_absolute() || !folder.is_dir() { return Err("Choose a local folder".into()); }
        write_atomic(&location(&app)?, &json!({"directory": folder}))?;
        Ok(Some(folder))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn import_sound_source(app: AppHandle, state: State<'_, SharedEngine>, title: String) -> Result<Value, String> {
    let selection = tauri::async_runtime::spawn_blocking(move || app.dialog().file()
        .set_title(title).add_filter("Reidom", &["sf2", "sf3", "sfz", "dspreset", "dslibrary",
            "multisample", "dls", "gig", "exs", "wav", "flac", "aif", "aiff", "json"]).blocking_pick_file())
        .await.map_err(|e| e.to_string())?;
    let Some(file) = selection else { return Ok(Value::Null); };
    let path = file.into_path().map_err(|e| e.to_string())?;
    let engine = std::sync::Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let import = engine.lock().map_err(|_| "JUCE engine state poisoned".to_string())?
            .prepare_sound_import(path)?;
        import()
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn list_sound_packs(state: State<'_, SharedEngine>) -> Result<Value, String> {
    Ok(call_engine(state, json!({"method":"sources.list"})).await?["sources"].take())
}
