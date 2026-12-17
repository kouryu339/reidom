use anyhow::{ensure, Context, Result};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};
pub struct Model {
    pub engine: Engine,
    pub id: &'static str,
    pub size: u64,
    sha: &'static str,
}
#[derive(Copy, Clone)]
pub enum Engine {
    Game,
    BasicPitch,
    OafDrums,
}
const VERSION: &str = "1.0.3";
const DRUM_REV: &str = "771fd5529062b9f6f0b58f01cc4b9819db046f4a";
pub static MODELS: [Model; 5] = [
    Model {
        id: "game-small",
        engine: Engine::Game,
        size: 45676364,
        sha: "00ba0c64115b6b874d9ea4afd3e6cf822abda2a04e52569233b0a044fd40e4e8",
    },
    Model {
        id: "game-medium",
        engine: Engine::Game,
        size: 179775226,
        sha: "5b7a21e64c6310efac399f5d12838fffa70565be162436b5a4a65f290721e7d8",
    },
    Model {
        id: "game-large",
        engine: Engine::Game,
        size: 361619205,
        sha: "8a5480539fe7d995800dc0efe149b83a1cd4f4e4a36aa2a1f7665f1765dcac08",
    },
    Model {
        id: "basic-pitch",
        engine: Engine::BasicPitch,
        size: 230444,
        sha: "2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec",
    },
    Model {
        id: "oaf-drums",
        engine: Engine::OafDrums,
        size: 5966247,
        sha: "23d4b05ce7e9715bdb4396823d68bc886e8a958fa9f6266c0f7132b78098b521",
    },
];
const FILES: [&str; 5] = [
    "config.json",
    "encoder.onnx",
    "segmenter.onnx",
    "bd2dur.onnx",
    "estimator.onnx",
];
impl Model {
    pub fn version(&self) -> &'static str {
        match self.engine {
            Engine::Game => VERSION,
            Engine::BasicPitch => "0.4.0",
            Engine::OafDrums => "569400",
        }
    }
    pub fn folder(&self, root: &Path) -> PathBuf {
        root.join(format!("{}-{}", self.id, self.version()))
    }
    pub fn ready(&self, root: &Path) -> bool {
        let dir = self.folder(root);
        let files: &[&str] = match self.engine {
            Engine::Game => &FILES,
            Engine::BasicPitch => &["nmp.onnx"],
            Engine::OafDrums => &["oaf_drums.onnx"],
        };
        fs::read_to_string(dir.join("installed")).is_ok_and(|v| v == self.sha)
            && files.iter().all(|f| {
                dir.join(f)
                    .metadata()
                    .is_ok_and(|m| m.is_file() && m.len() > 0)
            })
    }
    pub fn install(&self, root: &Path, progress: impl Fn(u32)) -> Result<()> {
        if self.ready(root) {
            return Ok(());
        }
        fs::create_dir_all(root)?;
        let lock = fs::File::options()
            .write(true)
            .create(true)
            .truncate(false)
            .open(root.join(format!(".install-{}.lock", self.id)))?;
        lock.try_lock()
            .map_err(|e| anyhow::anyhow!("Model install lock: {e}"))?;
        if self.ready(root) {
            return Ok(());
        }
        let stage = root.join(format!(".install-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&stage)?;
        let result = self.fetch(&stage, progress).and_then(|_| {
            let dest = self.folder(root);
            if !dest.exists() {
                fs::rename(&stage, &dest)?;
                return Ok(());
            }
            // Never delete an existing directory. Retain the damaged copy for recovery.
            ensure!(
                dest.join("installed").is_file(),
                "Model folder conflict: {}",
                dest.display()
            );
            let old = root.join(format!(".previous-{}", uuid::Uuid::new_v4()));
            fs::rename(&dest, &old)?;
            if let Err(e) = fs::rename(&stage, &dest) {
                fs::rename(&old, &dest).context("Restoring the previous model")?;
                return Err(e.into());
            }
            Ok(())
        });
        if result.is_err() {
            let _ = fs::remove_dir_all(&stage);
        }
        result
    }
    fn fetch(&self, stage: &Path, progress: impl Fn(u32)) -> Result<()> {
        let package = format!(
            "GAME-{VERSION}-{}-onnx",
            self.id.trim_start_matches("game-")
        );
        let url = match self.engine {
            Engine::Game=> format!("https://github.com/openvpi/GAME/releases/download/v{VERSION}/{package}.zip"),
            Engine::BasicPitch=>format!("https://raw.githubusercontent.com/spotify/basic-pitch/v{}/basic_pitch/saved_models/icassp_2022/nmp.onnx", self.version()),
            Engine::OafDrums=>format!("https://huggingface.co/thebluescreen/oaf-drums-onnx/resolve/{DRUM_REV}/oaf_drums.onnx"),
        };
        let mut response = reqwest::blocking::Client::builder()
            .https_only(true)
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(1200))
            .user_agent("Reidom")
            .build()?
            .get(url)
            .send()?
            .error_for_status()?;
        let path = stage.join("download.zip");
        let mut output = File::create(&path)?;
        let mut hash = Sha256::new();
        let mut bytes = 0;
        let mut buf = vec![0; 131072];
        loop {
            let n = response.read(&mut buf)?;
            if n == 0 {
                break;
            }
            bytes += n as u64;
            ensure!(bytes <= self.size, "Unexpected model size");
            hash.update(&buf[..n]);
            output.write_all(&buf[..n])?;
            progress((bytes * 95 / self.size) as u32);
        }
        drop(output);
        ensure!(
            bytes == self.size && format!("{:x}", hash.finalize()) == self.sha,
            "Model SHA-256 mismatch"
        );
        match self.engine {
            Engine::BasicPitch => fs::rename(&path, stage.join("nmp.onnx"))?,
            Engine::OafDrums => fs::rename(&path, stage.join("oaf_drums.onnx"))?,
            Engine::Game => Self::unpack_game(stage, &path, &package)?,
        }
        fs::write(stage.join("installed"), self.sha)?;
        Ok(())
    }
    fn unpack_game(stage: &Path, path: &Path, package: &str) -> Result<()> {
        let mut zip = zip::ZipArchive::new(File::open(path)?)?;
        for name in FILES {
            let mut item = zip.by_name(&format!("{package}/{name}")).context(name)?;
            ensure!(
                item.size() > 0 && item.size() < 600_000_000,
                "Unexpected model entry"
            );
            std::io::copy(&mut item, &mut File::create(stage.join(name))?)?;
        }
        drop(zip);
        fs::remove_file(path)?;
        let cfg: serde_json::Value = serde_json::from_slice(&fs::read(stage.join("config.json"))?)?;
        ensure!(
            cfg["samplerate"] == 44100 && cfg["timestep"] == 0.01,
            "Unsupported GAME sample rate"
        );
        Ok(())
    }
}
