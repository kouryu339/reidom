use super::{engine::call_engine, SharedEngine};
use serde_json::{json, Value};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub async fn engine_transport_state(state: State<'_, SharedEngine>) -> Result<Value, String> {
    call_engine(state, reidom_host::studio_request("engine_transport_state",&Value::Null)?).await
}
#[tauri::command]
pub async fn engine_audio_telemetry(state: State<'_, SharedEngine>) -> Result<Value, String> {
    call_engine(state, json!({"method":"audio.telemetry"})).await
}
#[tauri::command]
pub async fn engine_audition(
    state: State<'_, SharedEngine>,
    track_id: String,
    pitch: u8,
    velocity: Option<u8>,
) -> Result<Value, String> {
    call_engine(state,json!({"method":"notes.audition","track_id":track_id,"pitch":pitch,"velocity":velocity.unwrap_or(90)})).await
}
#[tauri::command]
pub async fn engine_audition_instrument(
    state: State<'_, SharedEngine>,
    project_id: String,
    edit_epoch: i64,
    instrument: String,
    soundfont: Option<Value>,
    track_id: Option<String>,
) -> Result<Value, String> {
    let mut request = json!({"method":"instrument.audition","project_id":project_id,
        "edit_epoch":edit_epoch,"instrument":instrument});
    if let Some(soundfont) = soundfont { request["soundfont"] = soundfont; }
    if let Some(track_id) = track_id { request["track_id"] = json!(track_id); }
    call_engine(state, request).await
}
#[tauri::command]
pub async fn engine_render_wav(
    app: AppHandle,
    encodings: State<'_, super::encode::Encodings>,
    state: State<'_, SharedEngine>,
    options: Option<Value>,
) -> Result<Value, String> {
    let options = options.unwrap_or_else(|| json!({}));
    let stems = match options.get("export_mode") {
        None => false,
        Some(mode) if mode == "mix" => false,
        Some(mode) if mode == "stems" => true,
        Some(_) => return Err("不支持的 WAV 导出方式".into()),
    };
    let format = match options["format"].as_str().unwrap_or("wav") {
        "wav"=>"wav",
        "mp3" if !stems=>"mp3",
        "flac" if !stems=>"flac",
        _=>return Err("Unsupported audio format".into()),
    };
    let destination = tauri::async_runtime::spawn_blocking(move || {
        let dialog = app.dialog().file();
        if stems {
            dialog.set_title("选择分轨 WAV 的保存目录").blocking_pick_folder()
        } else {
            dialog.add_filter(format.to_uppercase(), &[format]).set_file_name(format!("reidom.{format}")).blocking_save_file()
        }
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(destination) = destination else {
        return Ok(json!({"cancelled":true}));
    };
    let path = destination.into_path().map_err(|_| "无法读取保存路径")?;
    let mut request = json!({
        "method":"project.render_wav", "source":"user", "export_mode":if stems {"stems"} else {"mix"},
    });
    let encode=if format=="wav"{None}else{
        Some(super::encode::Encode::new(&path,format).map_err(|e|e.to_string())?)
    };
    request[if stems { "output_directory" } else { "output_path" }] = json!(encode.as_ref().map(|e|&e.wav).unwrap_or(&path));
    for key in [
        "sample_rate",
        "bit_depth",
        "start_beats",
        "end_beats",
        "tail_seconds",
        "expected_project_id",
        "expected_revision",
    ] {
        if let Some(value) = options.get(key) {
            request[key] = value.clone();
        }
    }
    let job=call_engine(state, request).await?;
    if let Some(task)=encode {
        encodings.register(job["job_id"].as_str().ok_or("No job id")?.to_owned(),task);
        return encodings.finish(job).await;
    }
    Ok(job)
}
#[tauri::command]
pub async fn engine_render_status(
    state: State<'_, SharedEngine>,
    encodings: State<'_, super::encode::Encodings>,
    job_id: String,
    cancel: Option<bool>,
) -> Result<Value, String> {
    if cancel.unwrap_or(false){
        encodings.cancel(&job_id);
        return call_engine(state,json!({"method":"render.cancel","job_id":job_id})).await;
    }
    let job=call_engine(state,json!({"method":"render.status","job_id":job_id})).await?;
    encodings.finish(job).await
}
