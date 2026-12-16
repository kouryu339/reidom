use anyhow::Result;
pub use reidom_host::local_models::Models;
use reidom_host::local_models::Request;
use serde_json::Value;
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub async fn local_models(
    window: tauri::Window,
    app: tauri::AppHandle,
    state: tauri::State<'_, Models>,
    mut request: Request,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    let models = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Value> {
        match request.action.as_str() {
            "choose_directory" => {
                if let Some(folder) = app.dialog().file().blocking_pick_folder() {
                    models.change(folder.into_path()?)?
                }
                request.action = "list".into();
            }
            "transcribe" => {
                let Some(file) = app
                    .dialog()
                    .file()
                    .add_filter("Audio", &["wav", "mp3", "flac"])
                    .blocking_pick_file()
                else {
                    return Ok(Value::Null);
                };
                request.path = Some(file.into_path()?);
            }
            _ => {}
        }
        models.dispatch(request)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}
