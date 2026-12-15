use reidom_host::EngineState;
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    net::TcpListener,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

pub fn parent(p: &Path) -> &Path {
    p.parent()
        .filter(|s| !s.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
}
fn prepare(path: &Path, bytes: &[u8]) -> std::io::Result<NamedTempFile> {
    let mut temp = NamedTempFile::new_in(parent(path))?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    Ok(temp)
}
pub fn write_new(path: &Path, bytes: &[u8]) -> Result<(), String> {
    prepare(path, bytes)
        .map_err(|e| e.to_string())?
        .persist_noclobber(path)
        .map_err(|e| e.to_string())?;
    Ok(())
}
struct FileOwner {
    path: PathBuf,
    previous: Vec<u8>,
    _lock: fs::File,
}
pub struct Session {
    pub engine: EngineState,
    owner: Option<FileOwner>,
    pub offline: bool,
}
impl Session {
    pub fn new(offline: bool) -> Result<Self, String> {
        let port = TcpListener::bind("127.0.0.1:0")
            .and_then(|l| l.local_addr())
            .map_err(|e| e.to_string())?
            .port();
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let mut engine =
            EngineState::file_session(&root, uuid::Uuid::new_v4().to_string(), port, offline);
        let status = engine.status();
        if status["healthy"] != true {
            return Err(status["diagnostic"].to_string());
        }
        Ok(Self {
            engine,
            owner: None,
            offline,
        })
    }
    pub fn load(&mut self, path: &Path, write: bool) -> Result<(), String> {
        let path = path.canonicalize().map_err(|e| e.to_string())?;
        let lock = if write {
            let mut name = path.as_os_str().to_owned();
            name.push(".lock");
            let lock = fs::OpenOptions::new()
                .create(true)
                .truncate(false)
                .read(true)
                .write(true)
                .open(name)
                .map_err(|e| e.to_string())?;
            lock.try_lock()
                .map_err(|_| "Project already has a writer")?;
            Some(lock)
        } else {
            None
        };
        let bytes = fs::read(&path).map_err(|e| e.to_string())?;
        let mut file: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
        let project = if file["schema"] == "reidom-project-file/v1" {
            file["project"].take()
        } else {
            file
        };
        self.engine
            .call(json!({"method":"project.import_json","source":"restore","project":project}))?;
        self.owner = lock.map(|_lock| FileOwner {
            path,
            previous: bytes,
            _lock,
        });
        Ok(())
    }
    pub fn writable(&self) -> bool {
        self.owner.is_some()
    }
    pub fn export(&mut self) -> Result<Vec<u8>, String> {
        let value = self.engine.call(json!({"method":"project.export_json"}))?;
        serde_json::to_vec_pretty(&value).map_err(|e| e.to_string())
    }
    pub fn save(&mut self) -> Result<(), String> {
        let bytes = self.export()?;
        let owner = self.owner.as_mut().ok_or("Read only")?;
        if fs::read(&owner.path).map_err(|e| e.to_string())? != owner.previous {
            return Err("文件已在外部变化，请另存工程".into());
        }
        if bytes == owner.previous {
            return Ok(());
        }
        prepare(&owner.path, &bytes)
            .map_err(|e| e.to_string())?
            .persist(&owner.path)
            .map_err(|e| e.to_string())?;
        owner.previous = bytes;
        Ok(())
    }
}
