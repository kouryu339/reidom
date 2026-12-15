use serde_json::{json, Value};
use tauri::State;

use super::{engine::call_engine, SharedEngine};

#[tauri::command]
pub async fn project_library(state: State<'_, SharedEngine>, action: String, id: Option<String>) -> Result<Value, String> {
    if !matches!(action.as_str(), "list" | "save" | "open") {
        return Err("不支持的项目操作".into());
    }
    call_engine(state, json!({"method":"document.library","action":action,"id":id})).await
}
