use std::sync::{Arc, Mutex};

use tauri::Manager;

mod app_paths;
mod restart;
mod launch;
mod local_models;
mod conversation_store;
mod commands;
use reidom_host as engine_client;
mod runtime_host;
mod state;
mod tool_service;

use engine_client::EngineState;
use state::AppState;
use tool_service::ToolServiceState;

#[tauri::command]
async fn open_practice_room(window: tauri::Window, app: tauri::AppHandle, title: String) -> Result<(), String> {
    if window.label() != "main" { return Err("Only the studio opens the practice room".into()); }
    if let Some(room) = app.get_webview_window("practice") {
        room.unminimize().map_err(|e| e.to_string())?;
        return room.set_focus().map_err(|e| e.to_string());
    }
    tauri::WebviewWindowBuilder::new(&app, "practice", tauri::WebviewUrl::App("practice.html".into()))
        .title(if title == "Practice room" { "Practice room" } else { "试奏室" })
        .inner_size(960.0, 620.0).min_inner_size(560.0, 390.0).build()
        .map(|_| ()).map_err(|e| e.to_string())
}

pub fn run() {
    if restart::run_helper() { return; }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_handle = app.handle().clone();
            app.manage(Mutex::new(AppState::new()));
            app.manage(commands::encode::Encodings::default());
            app.manage(commands::vst3::Vst3Session::default());
            app.manage(commands::practice::PracticeOwner::default());
            app.manage(commands::updates::Checks::default());
            let repo_root = app_paths::repo_root()?;
            let app_data = app.path().app_data_dir()?;
            commands::sound_packs::initialize(&app_handle).map_err(std::io::Error::other)?;
            let documents = app_data.join("projects").join("ai");
            std::fs::create_dir_all(&documents)?;
            std::env::set_var("REIDOM_DOCUMENT_DIR", &documents);
            std::env::set_var("REIDOM_LIBRARY_DIR", app_data.join("projects").join("library"));
            std::fs::write(documents.join("editing-guide.json"), commands::agents::EDITING_GUIDE)?;
            let credentials = commands::agents::DesktopCredentials::new();
            app.manage(local_models::Models::new(&app_data,app.path().app_local_data_dir()?.join("models"),credentials.mcp.clone()).map_err(std::io::Error::other)?);
            std::env::set_var("REIDOM_MCP_TOKEN", &credentials.mcp);
            let mut engine = EngineState::start(&repo_root, credentials.engine.clone());
            let endpoint = engine.address().to_string();
            let engine_ready = engine.call(serde_json::json!({"method":"document.publish"})).is_ok();
            let service = ToolServiceState::start(&repo_root, endpoint, credentials.clone());
            if engine_ready {
                if let Err(error) = commands::agents::export_agent_setup(&app_data, &service, &credentials) {
                    eprintln!("Reidom MCP setup: {error}");
                }
            }
            app.manage(Arc::new(Mutex::new(engine)));
            let tool_service = Arc::new(Mutex::new(service));
            app.manage(credentials);
            tool_service::spawn_supervisor(Arc::clone(&tool_service));
            app.manage(tool_service);
            AppState::spawn_runtime_connect(app_handle);
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "practice" && matches!(event, tauri::WindowEvent::Destroyed) { commands::practice::on_destroy(window); }
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                restart::confirm();
                if let Some(room) = window.app_handle().get_webview_window("practice") { let _ = room.destroy(); }
            }
        })
        .invoke_handler(tauri::generate_handler![
            launch::take_launch_target,
            open_practice_room,
            commands::updates::check_update,
            commands::updates::portable_status,
            commands::updates::prepare_update,
            commands::updates::restart_update,
            commands::updates::open_releases,
            local_models::local_models,
            commands::practice::practice_audio,
            commands::practice_excerpt::practice_excerpt,
            commands::sound_packs::list_sound_packs,
            commands::sound_packs::choose_sound_packs_directory,
            commands::sound_packs::import_sound_source,
            commands::system::console_environment,
            commands::projects::project_library,
            commands::engine::engine_status,
            commands::engine::engine_snapshot,
            commands::engine::engine_edit_mode,
            commands::engine::engine_device_settings,
            commands::engine::engine_configure_devices,
            commands::engine::engine_apply_command,
            commands::engine::engine_demo,
            commands::engine::engine_new_project,
            commands::engine::engine_import_midi,
            commands::engine::engine_export_midi,
            commands::engine::engine_import_project,
            commands::engine::engine_export_project,
            commands::audio::engine_render_wav,
            commands::audio::engine_render_status,
            commands::audio::engine_audio_telemetry,
            commands::audio::engine_audition_instrument,
            commands::audio::engine_transport_state,
            commands::audio::engine_audition,
            commands::vst3::vst3_choose,
            commands::vst3::vst3_render,
            commands::vst3::vst3_track,
            commands::engine::engine_write_autosave,
            commands::engine::engine_restore_autosave,
            commands::engine::engine_undo,
            commands::engine::engine_redo,
            commands::engine::engine_command_log,
            commands::system::tool_service_status,
            commands::disband::disband_credential,
            commands::agents::agent_setup,
            commands::ai::get_instance_status,
            commands::ai::ai_prepare_conversation,
            commands::ai::ai_send_message,
            commands::ai::ai_pending_messages,
            commands::ai::ai_pause_conversation,
            commands::ai::ai_close_conversation,
            commands::ai::ai_resolve_tool_permission,
            commands::ai::ai_runtime_snapshot,
            commands::history::ai_conversation_history,
            commands::providers::ai_get_provider_definitions,
            commands::providers::ai_configure_providers,
            commands::providers::ai_set_conversation_model,
            commands::system::validate_midi_selection
        ])
        .run(tauri::generate_context!())
        .expect("error while running Reidom Console");
}
