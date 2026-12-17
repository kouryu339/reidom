use anyhow::{ensure, Context, Result};
use ring::{digest, signature};
use semver::Version;
use std::{
    fs::{self, File},
    io::{self, Read, Seek, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use tempfile::NamedTempFile;

#[derive(Clone, Copy)]
pub enum Edition {
    Desktop,
    Cli,
}
impl Edition {
    fn name(self) -> &'static str {
        match self {
            Self::Desktop => "Reidom-Desktop",
            Self::Cli => "Reidom-CLI",
        }
    }
    fn launcher(self) -> &'static str {
        match self {
            Self::Desktop => "Start-Reidom.cmd",
            Self::Cli => "reidom.cmd",
        }
    }
    fn validate(self, dir: &Path) -> Result<()> {
        let files: &[&str] = match self {
            Self::Desktop => &[
                "reidom-console.exe",
                "reidom-engine.exe",
                "reidom-midi-tools.exe",
                "orbit/orbit-runtime.lock.json",
            ],
            Self::Cli => &["bin/reidom.exe", "bin/reidom-engine.exe", "web/index.html"],
        };
        for file in files.iter().copied().chain([self.launcher()]) {
            ensure!(dir.join(file).is_file(), "Missing {file}");
        }
        Ok(())
    }
}

fn public_key() -> Result<[u8; 32]> {
    let hex = option_env!("REIDOM_UPDATE_PUBLIC_KEY").context("Build has no update public key")?;
    ensure!(hex.len() == 64 && hex.is_ascii(), "Invalid update key");
    let mut key = [0; 32];
    for (i, b) in key.iter_mut().enumerate() {
        *b = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16)?;
    }
    Ok(key)
}

fn pointer(edition: Edition, current: &str, previous: &str) -> String {
    format!(
        "@rem previous={previous}\r\n@\"%~dp0versions\\{current}\\{}\" %*\r\n",
        edition.launcher()
    )
}

struct Install {
    root: PathBuf,
    edition: Edition,
    active: String,
}
impl Install {
    fn locate(edition: Edition, current: &str) -> Result<Self> {
        ensure!(
            cfg!(all(windows, target_arch = "x86_64")),
            "Requires portable Windows x64"
        );
        let exe = std::env::current_exe()?;
        let dir = exe
            .ancestors()
            .nth(match edition {
                Edition::Desktop => 1,
                Edition::Cli => 2,
            })
            .context("Missing install directory")?;
        let versions = dir.parent().context("Missing versions folder")?;
        let active = dir
            .file_name()
            .and_then(|s| s.to_str())
            .context("Missing version")?;
        ensure!(
            versions.ends_with("versions") && label(active)? == current,
            "Use the versioned portable distribution"
        );
        Ok(Self {
            root: versions.parent().context("Missing root")?.into(),
            edition,
            active: active.into(),
        })
    }
    fn previous(&self) -> Result<String> {
        let data = fs::read_to_string(self.root.join(self.edition.launcher()))?;
        let prev = data
            .lines()
            .next()
            .and_then(|s| s.strip_prefix("@rem previous="))
            .context("Unknown launcher")?;
        if !prev.is_empty() {
            label(prev)?;
        }
        ensure!(
            data == pointer(self.edition, &self.active, prev),
            "Launcher changed; restart from the root folder"
        );
        Ok(prev.into())
    }
    fn restart_dir(&self, expected: &str) -> Result<PathBuf> {
        let data = fs::read_to_string(self.root.join(self.edition.launcher()))?;
        let folder = data.split('\\').nth(1).context("Missing prepared version")?;
        ensure!(label(folder)? == expected && folder != self.active &&
            data == pointer(self.edition, folder, &self.active), "Update launcher changed");
        let dir = self.root.join("versions").join(folder);
        self.edition.validate(&dir)?;
        Ok(dir)
    }

    fn switch(&self, target: &str) -> Result<()> {
        label(target)?;
        self.edition
            .validate(&self.root.join("versions").join(target))?;
        let mut next = NamedTempFile::new_in(&self.root)?;
        next.write_all(pointer(self.edition, target, &self.active).as_bytes())?;
        next.as_file().sync_all()?;
        self.previous()?;
        next.persist(self.root.join(self.edition.launcher()))?;
        Ok(())
    }
}

// A random suffix keeps interrupted downloads and previously installed versions isolated.
fn label(folder: &str) -> Result<&str> {
    let (v, id) = folder.split_once('_').unwrap_or((folder, ""));
    ensure!(
        id.bytes().all(|b| b.is_ascii_alphanumeric()),
        "Invalid install folder"
    );
    Version::parse(v)?;
    Ok(v)
}

pub fn desktop_restart_dir(current: &str, expected: &str) -> Result<PathBuf> {
    Install::locate(Edition::Desktop, current)?.restart_dir(expected)
}

pub fn status(edition: Edition, current: &str) -> serde_json::Value {
    let previous = Install::locate(edition, current)
        .and_then(|i| i.previous())
        .ok();
    serde_json::json!({"supported":previous.is_some() && public_key().is_ok(),
        "previous":previous.as_deref().and_then(|v|label(v).ok())})
}

pub fn apply(edition: Edition, current: &str, target: Option<&str>) -> Result<String> {
    let install = Install::locate(edition, current)?;
    let lock = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(install.root.join(".update.lock"))?;
    lock.try_lock().context("Update already running")?;
    let previous = install.previous()?;
    let Some(target) = target else {
        ensure!(!previous.is_empty(), "No previous version");
        install.switch(&previous)?;
        return Ok(label(&previous)?.into());
    };
    let key = public_key()?;
    let release = super::check(current).map_err(anyhow::Error::msg)?;
    ensure!(
        release["prerelease"] == false
            && release["update_available"] == true
            && release["latest"] == target,
        "Check for a newer stable version again"
    );
    let tag = release["release_url"]
        .as_str()
        .unwrap()
        .rsplit('/')
        .next()
        .unwrap();
    let name = format!("{}-{target}-windows-x64.zip", edition.name());
    let url = format!("{}/download/{tag}/{name}", super::RELEASES);
    let client = reqwest::blocking::Client::builder()
        .https_only(true)
        .user_agent("Reidom-Updater")
        .timeout(Duration::from_secs(300))
        .build()?;
    let mut sig = Vec::new();
    client
        .get(format!("{url}.sig"))
        .send()?
        .error_for_status()?
        .take(65)
        .read_to_end(&mut sig)?;
    ensure!(sig.len() == 64, "Invalid signature size");
    let file = tempfile::tempfile_in(&install.root)?;
    let response = client.get(url).send()?.error_for_status()?;
    stage(&install, target, &name, response, file, &sig, &key)?;
    Ok(target.into())
}

fn stage(
    install: &Install,
    target: &str,
    name: &str,
    mut source: impl Read,
    mut file: File,
    sig: &[u8],
    key: &[u8],
) -> Result<()> {
    let mut hash = digest::Context::new(&digest::SHA256);
    let mut buf = [0; 65536];
    let mut size = 0;
    loop {
        let n = source.read(&mut buf)?;
        if n == 0 {
            break;
        }
        size += n;
        ensure!(size <= 512 * 1024 * 1024, "Update too large");
        hash.update(&buf[..n]);
        file.write_all(&buf[..n])?;
    }
    let hex: String = hash
        .finish()
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    signature::UnparsedPublicKey::new(&signature::ED25519, key)
        .verify(format!("{name}\n{hex}\n").as_bytes(), sig)
        .map_err(|_| anyhow::anyhow!("Invalid update signature"))?;
    file.rewind()?;
    let mut archive = zip::ZipArchive::new(file)?;
    ensure!(archive.len() <= 20000, "Too many entries");
    let staging = tempfile::Builder::new()
        .prefix(&format!("{target}_"))
        .tempdir_in(install.root.join("versions"))?;
    let prefix = Path::new(install.edition.name())
        .join("versions")
        .join(target);
    let mut remaining = 1024 * 1024 * 1024u64;
    for i in 0..archive.len() {
        let entry = archive.by_index(i)?;
        ensure!(
            !entry.is_symlink()
                && !entry.name().contains(':')
                && !entry.name().split(['/', '\\']).any(|c| c == ".."),
            "Unsafe ZIP member"
        );
        let path = entry.enclosed_name().context("Invalid ZIP path")?;
        if entry.is_dir() {
            continue;
        }
        // The outer launcher is always generated locally.
        if path == Path::new(install.edition.name()).join(install.edition.launcher()) {
            continue;
        }
        let dest = staging.path().join(path.strip_prefix(&prefix)?);
        fs::create_dir_all(dest.parent().context("Missing parent")?)?;
        let expected = entry.size();
        ensure!(expected <= remaining, "Expanded update too large");
        let mut out = File::create_new(dest)?;
        ensure!(
            io::copy(&mut entry.take(expected + 1), &mut out)? == expected,
            "Invalid file length"
        );
        remaining -= expected;
    }
    let folder = staging.path().file_name().unwrap().to_str().unwrap();
    install.switch(folder)?;
    let _ = staging.keep();
    Ok(())
}

#[cfg(test)]
mod tests;
