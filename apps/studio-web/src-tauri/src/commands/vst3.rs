use super::{engine::call_engine, SharedEngine};
use serde_json::{json, Value};
use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
pub struct Vst3Session {
    selection: Mutex<Option<Selection>>,
    busy: AtomicBool,
}

struct Busy<'a>(&'a AtomicBool);
impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}
impl Vst3Session {
    fn begin(&self) -> Result<Busy<'_>, String> {
        self.busy
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| "正在处理另一项 VST3 操作".to_string())?;
        Ok(Busy(&self.busy))
    }
}

#[derive(Clone)]
struct Selection {
    token: String,
    plugin: PathBuf,
    classes: Vec<Value>,
}

static NEXT: AtomicU64 = AtomicU64::new(0);
fn nonce() -> String {
    format!(
        "{}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}
struct WorkDir(PathBuf);
impl Drop for WorkDir {
    fn drop(&mut self) {
        for name in ["request.json", "result.json", "render.wav"] {
            let _ = fs::remove_file(self.0.join(name));
        }
        let _ = fs::remove_dir(&self.0);
    }
}

fn run(
    executable: &Path,
    request: &Value,
    timeout: Duration,
    publish: Option<&Path>,
) -> Result<Value, String> {
    let root = std::env::temp_dir().join(format!("reidom-vst3-{}", nonce()));
    fs::create_dir(&root).map_err(|e| e.to_string())?;
    let work = WorkDir(root);
    let input = work.0.join("request.json");
    let output = work.0.join("result.json");
    let payload = serde_json::to_vec(request).map_err(|e| e.to_string())?;
    if payload.len() > 4 * 1024 * 1024 {
        return Err("插件任务过大".into());
    }
    fs::write(&input, payload).map_err(|e| e.to_string())?;
    let mut command = Command::new(executable);
    command
        .arg("--vst3-worker")
        .arg(input)
        .arg(&output)
        .current_dir(&work.0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    for (key, _) in std::env::vars_os() {
        let normalized = key.to_string_lossy().to_ascii_uppercase();
        if normalized.contains("TOKEN")
            || normalized.contains("API_KEY")
            || normalized.contains("SECRET")
            || normalized.starts_with("REIDOM_")
        {
            command.env_remove(key);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("无法启动 VST3 处理进程：{e}"))?;
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return Err("插件进程异常退出，工程未受影响".into()),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("插件没有响应，已停止处理".into());
            }
        }
    }
    let metadata = fs::metadata(&output).map_err(|_| "插件未返回处理结果")?;
    if metadata.len() > 256 * 1024 {
        return Err("插件响应无效".into());
    }
    let result: Value = serde_json::from_slice(&fs::read(&output).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    if result.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err(result
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("插件无法处理")
            .into());
    }
    if let Some(destination) = publish {
        let wav = work.0.join("render.wav");
        let mut input = File::open(wav).map_err(|_| "插件没有生成 WAV")?;
        let mut target = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(destination)
            .map_err(|e| format!("无法创建导出文件（不会覆盖旧文件）：{e}"))?;
        let copied = std::io::copy(&mut input, &mut target).and_then(|_| target.sync_all());
        drop(target);
        if let Err(error) = copied {
            let _ = fs::remove_file(destination);
            return Err(format!("WAV 写入失败：{error}"));
        }
    }
    Ok(result.get("result").cloned().unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn vst3_choose(
    app: AppHandle,
    engine: State<'_, SharedEngine>,
    session: State<'_, Vst3Session>,
    bundle: bool,
) -> Result<Option<Value>, String> {
    let _busy = session.begin()?;
    let executable = engine.lock().map_err(|e| e.to_string())?.executable();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let dialog = app.dialog().file().set_title("选择信任的本地 VST3 插件");
        if bundle {
            dialog.blocking_pick_folder()
        } else {
            dialog.add_filter("VST3", &["vst3"]).blocking_pick_file()
        }
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(path) = picked else { return Ok(None) };
    let plugin = fs::canonicalize(path.into_path().map_err(|_| "无法读取插件路径")?)
        .map_err(|e| e.to_string())?;
    if !plugin
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("vst3"))
    {
        return Err("请选择 .vst3 文件或 .vst3 插件包".into());
    }
    let candidate = plugin.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        run(
            &executable,
            &json!({"operation":"probe","plugin":candidate}),
            Duration::from_secs(12),
            None,
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    let classes = result
        .get("classes")
        .and_then(Value::as_array)
        .cloned()
        .filter(|items| !items.is_empty())
        .ok_or("插件没有可用的音源或效果")?;
    let token = nonce();
    *session.selection.lock().map_err(|e| e.to_string())? = Some(Selection {
        token: token.clone(),
        plugin,
        classes: classes.clone(),
    });
    Ok(Some(json!({"session":token,"classes":classes})))
}

#[tauri::command]
pub async fn vst3_render(
    app: AppHandle,
    engine: State<'_, SharedEngine>,
    session: State<'_, Vst3Session>,
    selection: String,
    class_id: String,
    music: Option<Value>,
) -> Result<Option<Value>, String> {
    let _busy = session.begin()?;
    let chosen = session
        .selection
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .filter(|value| value.token == selection)
        .cloned()
        .ok_or("请重新选择插件")?;
    let class = chosen
        .classes
        .iter()
        .find(|item| item.get("id").and_then(Value::as_str) == Some(class_id.as_str()))
        .ok_or("插件条目已经变化")?;
    let instrument = class.get("instrument").and_then(Value::as_bool) == Some(true);
    let executable = engine.lock().map_err(|e| e.to_string())?.executable();
    tauri::async_runtime::spawn_blocking(move || {
        let mut request = json!({"operation":if instrument {"instrument"} else {"effect"},
            "plugin":chosen.plugin,"class_id":class_id});
        if instrument {
            let music = music.ok_or("先选择一个有音符的 MIDI 片段")?;
            request["notes"] = music.get("notes").cloned().ok_or("片段没有音符")?;
            request["seconds"] = music.get("seconds").cloned().ok_or("片段时长无效")?;
        } else {
            let Some(input) = app
                .dialog()
                .file()
                .set_title("选择要处理的 WAV")
                .add_filter("WAV", &["wav"])
                .blocking_pick_file()
            else {
                return Ok(None);
            };
            request["input"] = json!(input.into_path().map_err(|_| "无法读取 WAV 路径")?);
        }
        let Some(output) = app
            .dialog()
            .file()
            .set_title("导出处理结果")
            .add_filter("WAV", &["wav"])
            .set_file_name("reidom-vst3.wav")
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let destination = output.into_path().map_err(|_| "无法读取保存位置")?;
        if destination.exists() {
            return Err("保存路径已存在，请换一个文件名".into());
        }
        let result = run(
            &executable,
            &request,
            Duration::from_secs(120),
            Some(&destination),
        )?;
        Ok(Some(result))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn vst3_track(
    window: tauri::Window,
    engine: State<'_, SharedEngine>,
    session: State<'_, Vst3Session>,
    target: Value,
    action: String,
    selection: Option<String>,
    class_id: Option<String>,
) -> Result<Value, String> {
    let _busy = session.begin()?;
    let practice = action=="practice_attach" && window.label()=="practice";
    if !practice && window.label()!="main" {return Err("Invalid plugin target".into());}
    let instrument = practice || target.get("instrument").and_then(Value::as_bool).unwrap_or(false);
    let mut request = json!({"method":"vst3.manage","action":action,"instrument":instrument});
    for key in [
        "project_id",
        "track_id",
        "slot_id",
        "edit_epoch",
        "revision",
    ] {
        if let Some(value) = target.get(key) {
            request[key] = value.clone();
        }
    }
    let mut grant = None;
    if action == "attach" || practice {
        let chosen = session
            .selection
            .lock()
            .map_err(|e| e.to_string())?
            .as_ref()
            .filter(|entry| Some(entry.token.as_str()) == selection.as_deref())
            .cloned()
            .ok_or("请重新打开原生选择器选择插件")?;
        let class = chosen
            .classes
            .iter()
            .find(|item| {
                item.get("id").and_then(Value::as_str) == class_id.as_deref()
                    && item.get("instrument").and_then(Value::as_bool) == Some(instrument)
            })
            .ok_or(if instrument { "请选择 VST3 乐器" } else { "请选择 VST3 效果器" })?;
        let id = nonce();
        let path = std::env::temp_dir().join(format!("reidom-vst-grant-{id}.json"));
        let mut payload = json!({"plugin":chosen.plugin,"class_id":class_id,"name":class.get("name"),"instrument":instrument,
            "project_id":request["project_id"],"track_id":request["track_id"],"revision":request["revision"],"edit_epoch":request["edit_epoch"]});
        if practice {
            let sid=target["session"].as_str().filter(|v| !v.is_empty() && v.len()<=80).ok_or("Invalid practice session")?;
            payload["practice_session"]=json!(sid);
            request=json!({"method":"practice.select","instrument":"vst3","session":sid});
        }
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|e| e.to_string())?;
        grant = Some(path);
        use std::io::Write;
        if let Err(err) = file.write_all(payload.to_string().as_bytes()) {
            drop(file);
            let _ = fs::remove_file(grant.as_ref().unwrap());
            return Err(err.to_string());
        }
        request["grant"] = json!(id);
    }
    let result = call_engine(engine, request).await;
    if let Some(path) = grant {
        let _ = fs::remove_file(path);
    }
    result
}
