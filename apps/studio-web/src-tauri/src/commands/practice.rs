use super::{engine::call_engine,SharedEngine};
use serde_json::{json,Value};
use std::sync::{Arc,Mutex};
use tauri::{Manager,State,Window};

#[derive(Default)]
pub struct PracticeOwner(Mutex<Option<String>>);

#[tauri::command]
pub async fn practice_audio(window:Window, engine:State<'_,SharedEngine>,
    session:String, action:String, input:Option<Value>) -> Result<Value,String> {
    if window.label()!="practice" || session.is_empty() || session.len()>80 {return Err("Invalid practice window".into());}
    if action=="begin" {
        let client=Arc::clone(engine.inner());
        let owner=window.state::<PracticeOwner>();
        *owner.0.lock().map_err(|e|e.to_string())?=Some(session.clone());
        return tauri::async_runtime::spawn_blocking(move || {
            let mut engine=client.lock().map_err(|e|e.to_string())?;
            if window.app_handle().get_webview_window("practice").is_none() ||
                window.state::<PracticeOwner>().0.lock().map_err(|e|e.to_string())?.as_ref()!=Some(&session) {
                return Err("Practice window already closed".into());
            }
            engine.call(json!({"method":"practice.begin","session":session}))
        }).await.map_err(|e|e.to_string())?;
    }
    let data=input.unwrap_or(Value::Null);
    let request=match action.as_str() {
        "select"=>{ if data["instrument"]=="vst3" {return Err("Use the native instrument picker".into());}
            json!({"instrument":data["instrument"],"soundfont":data["soundfont"]}) },
        "stop"|"midi_inputs"|"midi_start"|"midi_read"|"midi_end"=>json!({}),
        "notes"=>json!({"notes":data["notes"],"tempo":data["tempo"]}),
        _=>return Err("Unknown practice action".into()),
    };
    let mut request=request;
    request["session"]=json!(session);request["method"]=json!(format!("practice.{action}"));
    call_engine(engine,request).await
}

pub fn on_destroy(window:&Window) {
    let Some(owner)=window.try_state::<PracticeOwner>() else {return};
    let Some(session)=owner.0.lock().ok().and_then(|mut v|v.take()) else {return};
    let engine=Arc::clone(window.state::<SharedEngine>().inner());
    tauri::async_runtime::spawn_blocking(move || {
        if let Ok(mut client)=engine.lock() {let _=client.call(json!({"method":"practice.close","session":session}));}
    });
}
