use super::SharedEngine;
use serde_json::{json, Value};
use std::{fs, path::PathBuf, sync::Arc, time::{Duration, Instant}};
use tauri::{ipc::Response, State, Window};

struct PreviewFile(PathBuf);
impl Drop for PreviewFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
        if let Some(dir) = self.0.parent() {
            let _ = fs::remove_dir(dir);
        }
    }
}

#[tauri::command]
pub async fn practice_excerpt(
    window: Window,
    state: State<'_, SharedEngine>,
    project_id: String,
    revision: u64,
    start_beats: f64,
    end_beats: f64,
) -> Result<Response, String> {
    if window.label() != "practice" || project_id.is_empty() || project_id.len() > 128
        || !start_beats.is_finite() || !end_beats.is_finite()
        || start_beats < 0.0 || end_beats <= start_beats || end_beats > 100_000.0
    {
        return Err("Invalid project preview request".into());
    }
    let engine = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let dir = std::env::temp_dir().join(format!("reidom-practice-preview-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).map_err(|e| e.to_string())?;
        let wav = PreviewFile(dir.join("preview.wav"));
        let call = |request: Value| engine.lock().map_err(|e| e.to_string())?.call(request);
        let mut job = call(json!({
            "method":"project.render_wav","practice_preview":true,
            "expected_project_id":project_id,"expected_revision":revision,
            "output_path":wav.0,"sample_rate":44100,"bit_depth":16,
            "start_beats":start_beats,"end_beats":end_beats,"tail_seconds":0.25
        }))?;
        let id = job["job_id"].as_str().ok_or("Preview did not start")?.to_owned();
        let deadline = Instant::now() + Duration::from_secs(16);
        while job["complete"] != true {
            if Instant::now() >= deadline {
                let _ = call(json!({"method":"render.cancel","job_id":id}));
                return Err("Project preview timed out".into());
            }
            std::thread::sleep(Duration::from_millis(35));
            job = call(json!({"method":"render.status","job_id":id}))?;
        }
        if job["success"] != true {
            return Err(job["error"].as_str().unwrap_or("Project preview failed").to_owned());
        }
        if fs::metadata(&wav.0).map_err(|e| e.to_string())?.len() > 6 * 1024 * 1024 {
            return Err("Project preview exceeded the audio size limit".into());
        }
        fs::read(&wav.0).map(Response::new).map_err(|e| e.to_string())
    }).await.map_err(|e| e.to_string())?
}
