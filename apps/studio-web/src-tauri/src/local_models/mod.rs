mod audio;
mod basic_pitch;
mod bridge;
mod catalog;
mod game;
mod output;
#[cfg(test)]
mod tests;
use anyhow::{ensure, Result};
use catalog::{Engine, MODELS};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri_plugin_dialog::DialogExt;

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct Request {
    action: String,
    #[serde(default)]
    model: String,
    #[serde(default)]
    path: Option<PathBuf>,
    #[serde(default)]
    language: Option<String>,
    #[serde(default)]
    bpm: Option<f64>,
    #[serde(default)]
    job_id: Option<String>,
}
#[derive(Clone, Serialize)]
struct Job {
    id: String,
    model: String,
    action: String,
    state: String,
    progress: u32,
    result: Value,
}
struct Data {
    root: PathBuf,
    jobs: Vec<Job>,
}
#[derive(Clone)]
pub struct Models {
    config: PathBuf,
    data: Arc<Mutex<Data>>,
}
impl Models {
    pub fn new(app_data: &Path, default: PathBuf, token: String) -> Result<Self> {
        let config = app_data.join("private/local-models.json");
        let root = fs::read(&config)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<PathBuf>(&bytes).ok())
            .filter(|p| p.is_absolute())
            .unwrap_or(default);
        let manager = Self {
            config,
            data: Arc::new(Mutex::new(Data { root, jobs: vec![] })),
        };
        if let Err(e) = bridge::start(manager.clone(), token) {
            eprintln!("Local model MCP unavailable: {e}");
        }
        Ok(manager)
    }
    fn change(&self, path: PathBuf) -> Result<()> {
        let mut d = self.data.lock().unwrap();
        ensure!(
            !d.jobs.last().is_some_and(|j| j.state == "running"),
            "Task running"
        );
        ensure!(path.is_absolute() && path.is_dir(), "Invalid directory");
        crate::conversation_store::write_atomic(&self.config, &json!(path))
            .map_err(anyhow::Error::msg)?;
        d.root = path;
        d.jobs.clear();
        Ok(())
    }
    fn dispatch(&self, r: Request) -> Result<Value> {
        let mut d = self.data.lock().unwrap();
        if r.action == "list" {
            let models=MODELS.iter().map(|m|json!({"id":m.id,"bytes":m.size,"version":m.version(),"ready":m.ready(&d.root),"polyphonic":matches!(m.engine,Engine::BasicPitch)})).collect::<Vec<_>>();
            return Ok(json!({"directory":d.root,"models":models,"job":d.jobs.last()}));
        }
        if r.action == "status" {
            let job = d
                .jobs
                .iter()
                .find(|j| Some(&j.id) == r.job_id.as_ref())
                .ok_or_else(|| anyhow::anyhow!("Unknown or expired job"))?;
            return Ok(json!(job));
        }
        let model = MODELS
            .iter()
            .find(|m| m.id == r.model)
            .ok_or_else(|| anyhow::anyhow!("Unknown model"))?;
        let root = d.root.clone();
        let install = r.action == "download";
        ensure!(install || r.action == "transcribe", "Invalid model action");
        if install && model.ready(&root) {
            return Ok(json!({"model":model.id,"state":"ready"}));
        }
        if let Some(job) = d.jobs.last().filter(|j| j.state == "running") {
            if install && job.model == model.id && job.action == r.action {
                return Ok(json!(job));
            }
            anyhow::bail!("Another model task is running: {}", job.id);
        }
        let bpm = r.bpm.unwrap_or(120.);
        let language = r.language.unwrap_or_else(|| "zh".into());
        if !install {
            ensure!(model.ready(&root), "Download the model first");
            ensure!(
                r.path.is_some()
                    && (20.0..=300.0).contains(&bpm)
                    && matches!(language.as_str(), "zh" | "en" | "ja" | "yue"),
                "Invalid path, tempo or language"
            );
        }
        let id = uuid::Uuid::new_v4().simple().to_string();
        let job = Job {
            id: id.clone(),
            action: r.action,
            model: r.model,
            state: "running".into(),
            progress: 0,
            result: Value::Null,
        };
        let receipt = json!(job);
        d.jobs.push(job);
        let data = self.data.clone();
        let spawn = std::thread::Builder::new()
            .name("local-model".into())
            .spawn(move || {
                let progress = |p| {
                    data.lock().unwrap().jobs.last_mut().unwrap().progress = p;
                };
                let result = std::panic::catch_unwind(|| -> Result<Value> {
                    if install {
                        model.install(&root, progress)?;
                        return Ok(json!({"installed":true}));
                    }
                    let file = r.path.unwrap();
                    let folder = model.folder(&root);
                    let notes = match model.engine {
                        Engine::Game => game::transcribe(
                            &folder,
                            &audio::decode(&file, audio::RATE)?,
                            &language,
                            progress,
                        )?,
                        Engine::BasicPitch => basic_pitch::transcribe(
                            &folder,
                            &audio::decode(&file, basic_pitch::RATE)?,
                            progress,
                        )?,
                    };
                    output::publish(&root, &id, model.id, bpm, &notes)
                })
                .unwrap_or_else(|_| Err(anyhow::anyhow!("Model worker failed")));
                let mut state = data.lock().unwrap();
                let j = state.jobs.last_mut().unwrap();
                match result {
                    Ok(v) => {
                        j.state = "complete".into();
                        j.result = v;
                        j.progress = 100;
                    }
                    Err(e) => {
                        j.state = "failed".into();
                        j.result = json!({"error":format!("{e:#}")});
                    }
                }
            });
        if let Err(e) = spawn {
            d.jobs.pop();
            return Err(e.into());
        }
        if d.jobs.len() > 32 {
            d.jobs.remove(0);
        }
        Ok(receipt)
    }
}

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
