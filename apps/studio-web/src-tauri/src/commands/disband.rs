//! The webview can replace a key or check presence, never retrieve it.
#[tauri::command]
pub async fn disband_credential(window: tauri::Window, action: String, key: Option<String>) -> Result<bool, String> {
    if window.label() != "main" { return Err("Main window required".into()); }
    tauri::async_runtime::spawn_blocking(move || reidom_host::disband::credential(&action, key))
        .await.map_err(|_| "Credential store unavailable".to_string())?
}
