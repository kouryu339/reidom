use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};

#[derive(Default)]
pub struct Encodings(Mutex<Option<(String, Arc<Encode>)>>);

pub struct Encode {
    path: PathBuf,
    pub wav: PathBuf,
    stage: PathBuf,
    program: PathBuf,
    cancelled: AtomicBool,
    started: AtomicBool,
}
impl Drop for Encode {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.wav);
        let _ = fs::remove_file(&self.stage);
    }
}
impl Encode {
    pub fn new(path: &Path, format: &str) -> Result<Self> {
        ensure!(
            matches!(format, "mp3" | "flac")
                && path
                    .extension()
                    .and_then(|v| v.to_str())
                    .is_some_and(|v| v.eq_ignore_ascii_case(format)),
            "请选择 .{format} 文件"
        );
        let program = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
            .filter(|dir| dir.is_absolute())
            .map(|dir| {
                dir.join(if cfg!(windows) {
                    "ffmpeg.exe"
                } else {
                    "ffmpeg"
                })
            })
            .find(|p| p.is_file())
            .context("未找到 FFmpeg，请将其加入 PATH 后重启，或选择 WAV")?;
        let uid = uuid::Uuid::new_v4();
        Ok(Self {
            path: path.to_owned(),
            program,
            wav: path.with_file_name(format!(".{uid}.wav")),
            stage: path.with_file_name(format!(".{uid}.{format}")),
            cancelled: false.into(),
            started: false.into(),
        })
    }
    fn run(&self) -> Result<()> {
        let mut cmd = Command::new(&self.program);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        cmd.args(["-nostdin", "-loglevel", "error", "-n", "-i"])
            .arg(&self.wav)
            .args(["-map", "0:a:0", "-map_metadata", "-1"]);
        if self.stage.extension().unwrap() == "mp3" {
            cmd.args(["-c:a", "libmp3lame", "-b:a", "320k"]);
        } else {
            cmd.args(["-c:a", "flac", "-compression_level", "5"]);
        }
        let mut child = cmd.arg(&self.stage).spawn().context("FFmpeg")?;
        loop {
            if self.cancelled.load(Ordering::Acquire) {
                let _ = child.kill();
                let _ = child.wait();
                return Ok(());
            }
            if let Some(code) = child.try_wait()? {
                ensure!(code.success(), "FFmpeg 编码失败 ({code})");
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        ensure!(self.stage.metadata()?.len() > 0, "Empty audio");
        fs::rename(&self.stage, &self.path).context("保存编码文件")?;
        Ok(())
    }
}
impl Encodings {
    pub fn register(&self, id: String, task: Encode) {
        *self.0.lock().unwrap() = Some((id, Arc::new(task)));
    }
    pub fn cancel(&self, id: &str) {
        if let Some((_, task)) = self.0.lock().unwrap().as_ref().filter(|(k, _)| k == id) {
            task.cancelled.store(true, Ordering::Release);
        }
    }
    pub async fn finish(&self, mut job: Value) -> Result<Value, String> {
        if job["complete"] != true {
            return Ok(job);
        }
        let task = {
            let guard = self.0.lock().unwrap();
            let Some((_, task)) = guard
                .as_ref()
                .filter(|(id, _)| job["job_id"] == id.as_str())
            else {
                return Ok(job);
            };
            if task.started.swap(true, Ordering::AcqRel) {
                return Err("Encoding in progress".into());
            }
            task.clone()
        };
        let result = if job["success"] == true {
            let work = task.clone();
            tauri::async_runtime::spawn_blocking(move || work.run())
                .await
                .map_err(|e| e.to_string())
                .and_then(|r| r.map_err(|e| format!("{e:#}")))
        } else {
            Ok(())
        };
        let mut guard = self.0.lock().unwrap();
        if guard.as_ref().is_some_and(|(_, v)| Arc::ptr_eq(&task, v)) {
            guard.take();
        }
        result?;
        job["file_path"] = json!(task.path);
        if task.cancelled.load(Ordering::Acquire) {
            job["cancelled"] = json!(true);
        }
        Ok(job)
    }
}

#[cfg(test)]
#[test]
#[ignore = "requires local FFmpeg"]
fn encode_mix() {
    for ext in ["mp3", "flac"] {
        let dest = std::env::temp_dir().join(format!("{}.{}", uuid::Uuid::new_v4(), ext));
        let task = Encode::new(&dest, ext).unwrap();
        assert!(Command::new(&task.program)
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=0.5"
            ])
            .arg(&task.wav)
            .status()
            .unwrap()
            .success());
        task.run().unwrap();
        assert!(Command::new(&task.program)
            .args(["-v", "error", "-i"])
            .arg(&dest)
            .args(["-f", "null", "-"])
            .status()
            .unwrap()
            .success());
        fs::remove_file(dest).unwrap();
    }
}
