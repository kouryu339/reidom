use crate::session::Session;
use axum::{
    extract::{DefaultBodyLimit, OriginalUri, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::watch;
#[derive(Clone)]
struct Host {
    session: Arc<Mutex<Session>>,
    root: PathBuf,
    token: String,
    origin: String,
    clock: watch::Sender<u64>,
}
pub fn serve(session: Session) -> Result<(), String> {
    let root = std::env::var_os("REIDOM_WEB_DIR")
        .map(PathBuf::from)
        .unwrap_or(crate::resource_root()?.join(if option_env!("REIDOM_UPDATE_PUBLIC_KEY").is_some() {
            "web"
        } else {
            "apps/studio-web/dist"
        }))
        .canonicalize()
        .map_err(|_| "Build studio-web first")?;
    if !root.join("index.html").is_file() {
        return Err("Studio index.html missing".into());
    }
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;
    runtime.block_on(async move {
        let socket = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| e.to_string())?;
        let origin = format!("http://{}", socket.local_addr().map_err(|e| e.to_string())?);
        let token = uuid::Uuid::new_v4().to_string();
        println!("{origin}/#reidom={token}");
        let state = Host {
            session: Arc::new(Mutex::new(session)),
            root,
            origin,
            token,
            clock: watch::channel(0).0,
        };
        let app = Router::new()
            .route("/api/v1", post(rpc))
            .fallback(get(asset))
            .layer(DefaultBodyLimit::max(8 * 1024 * 1024))
            .with_state(state);
        axum::serve(socket, app)
            .with_graceful_shutdown(async {
                let _ = tokio::signal::ctrl_c().await;
            })
            .await
            .map_err(|e| e.to_string())
    })
}
async fn asset(
    State(host): State<Host>,
    OriginalUri(uri): OriginalUri,
) -> Result<impl axum::response::IntoResponse, StatusCode> {
    let name = match uri.path() {
        "/" => "index.html",
        p => p.trim_start_matches('/'),
    };
    if !(name == "index.html"
        || name.starts_with("assets/")
        || name == "reidom.js"
        || name == "viewer.js")
        || name.contains("..")
        || name.contains(['\\', ':'])
    {
        return Err(StatusCode::NOT_FOUND);
    }
    let path = host
        .root
        .join(name)
        .canonicalize()
        .map_err(|_| StatusCode::NOT_FOUND)?;
    if !path.starts_with(&host.root) {
        return Err(StatusCode::NOT_FOUND);
    }
    let data = tokio::task::spawn_blocking(move || std::fs::read(path))
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .map_err(|_| StatusCode::NOT_FOUND)?;
    Ok((
        [
            (
                "content-type",
                mime_guess::from_path(name)
                    .first_or_octet_stream()
                    .to_string(),
            ),
            ("referrer-policy", "no-referrer".into()),
            ("cache-control", "no-store".into()),
            ("x-frame-options", "SAMEORIGIN".into()),
        ],
        data,
    ))
}
async fn rpc(
    State(host): State<Host>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, StatusCode> {
    if headers.get("origin").and_then(|v| v.to_str().ok()) != Some(host.origin.as_str())
        || headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.strip_prefix("Bearer "))
            != Some(host.token.as_str())
    {
        return Err(StatusCode::FORBIDDEN);
    }
    if body["name"] == "watch" {
        let mut rx = host.clock.subscribe();
        if body["since"] == *rx.borrow_and_update() {
            let _ = tokio::time::timeout(Duration::from_secs(15), rx.changed()).await;
        }
        return Ok(Json(json!({"version":*rx.borrow()})));
    }
    tokio::task::spawn_blocking(move || {
        let mut s = host
            .session
            .lock()
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        let name = body["name"].as_str().unwrap_or_default();
        let result = dispatch(&mut s, name, &body["args"]);
        let persistent = match name {
            "engine_undo" | "engine_redo" => result.is_ok(),
            "engine_apply_command" => result.as_ref().is_ok_and(|v| {
                v["base_revision"] != v["result_revision"] && v["duplicate"] != true
            }),
            _ => false,
        };
        let save_error = if persistent { s.save().err() } else { None };
        if result.is_ok()
            && matches!(
                name,
                "engine_apply_command" | "engine_edit_mode" | "engine_undo" | "engine_redo"
            )
        {
            host.clock.send_modify(|n| *n += 1);
        }
        Ok(Json(match result {
            Ok(data) => {
                json!({"result":data,"version":*host.clock.borrow(),"saveError":save_error})
            }
            Err(e) => json!({"error":e}),
        }))
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}
fn dispatch(s: &mut Session, name: &str, a: &Value) -> Result<Value, String> {
    let request = match name {
        "capabilities" => return Ok(json!({"write":s.writable(),"audio":!s.offline})),
        "engine_snapshot"
        | "engine_export_project"
        | "engine_export_midi"
        | "engine_command_log"
        | "engine_transport_state" => reidom_host::studio_request(name, a)?,
        "engine_audition" if !s.offline => {
            json!({"method":"notes.audition","track_id":a["trackId"],"pitch":a["pitch"],"velocity":a["velocity"]})
        }
        "engine_audition_instrument" if !s.offline => {
            json!({"method":"instrument.audition","project_id":a["projectId"],"edit_epoch":a["editEpoch"],"instrument":a["instrument"],"soundfont":a["soundfont"]})
        }
        "list_sound_packs" => {
            return Ok(s.engine.call(json!({"method":"sources.list"}))?["sources"].take())
        }
        "engine_edit_mode" | "engine_undo" | "engine_redo" if s.writable() => {
            reidom_host::studio_request(name, a)?
        }
        "engine_write_autosave" if s.writable() => {
            s.save()?;
            return Ok(json!({"saved":true}));
        }
        "engine_apply_command" => {
            let c = &a["command"];
            let ty = c["type"].as_str().ok_or("Missing command")?;
            if c["source"] != "user"
                || !c["edit_epoch"].is_number()
                || c["payload"]["recording"] == true
            {
                return Err("Invalid web command".into());
            }
            if !s.writable()
                && !matches!(
                    ty,
                    "selection.set" | "transport.set_state" | "transport.panic"
                )
            {
                return Err("Read only".into());
            }
            if s.offline && c["payload"]["playing"] == true {
                return Err("Offline session".into());
            }
            reidom_host::studio_request(name, a)?
        }
        _ => return Err(format!("Unavailable in this session: {name}")),
    };
    s.engine.call(request)
}
