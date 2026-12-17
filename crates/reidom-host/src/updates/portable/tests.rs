use super::*;
use std::process::Command;

#[test]
fn rejects_unsafe_launch_paths() {
    for value in ["../bad", "1.2.3_x&cmd", "1.2.3_..", "1.2.3_%path%"] {
        assert!(label(value).is_err());
    }
}

#[cfg(windows)]
#[test]
fn publisher_to_installer_and_rollback() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path();
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/portable-release.mjs");
    let private = root.join("test.pem");
    let output = Command::new("node")
        .arg(&script)
        .arg("keygen")
        .arg(&private)
        .output()?;
    ensure!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let hex = String::from_utf8(output.stdout)?;
    let hex = hex.trim();
    let key: Vec<u8> = (0..64)
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
        .collect();
    for edition in [Edition::Desktop, Edition::Cli] {
        let src = root.join(edition.name());
        let old = src.join("versions/1.0.0");
        let launcher = src.join(edition.launcher());
        let files: &[&str] = match edition {
            Edition::Desktop => &[
                "reidom-console.exe",
                "reidom-engine.exe",
                "reidom-midi-tools.exe",
                "orbit/orbit-runtime.lock.json",
            ],
            Edition::Cli => &[
                "bin/reidom.exe",
                "bin/reidom-engine.exe",
                "bin/reidom-midi-tools.exe",
                "bin/DirectML.dll",
                "web/index.html",
            ],
        };
        for file in files.iter().copied().chain([edition.launcher()]) {
            let path = old.join(file);
            fs::create_dir_all(path.parent().unwrap())?;
            fs::write(path, hex)?;
        }
        fs::write(old.join(edition.launcher()), "@echo version2 %1\r\n")?;
        let output = Command::new("node")
            .arg(&script)
            .arg("pack")
            .arg(&private)
            .args([edition.name().strip_prefix("Reidom-").unwrap(), "2.0.0"])
            .arg(&old)
            .arg(root)
            .env("REIDOM_UPDATE_PUBLIC_KEY", hex)
            .output()?;
        ensure!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let name = format!("{}-2.0.0-windows-x64.zip", edition.name());
        let bytes = fs::read(root.join(&name))?;
        let sig = fs::read(root.join(format!("{name}.sig")))?;
        let install = Install {
            root: src.clone(),
            edition,
            active: "1.0.0".into(),
        };
        fs::write(&launcher, pointer(edition, "1.0.0", ""))?;
        let run = |data: &[u8], name: &str| {
            stage(
                &install,
                "2.0.0",
                name,
                data,
                tempfile::tempfile()?,
                &sig,
                &key,
            )
        };
        assert!(run(&bytes[1..], &name).is_err());
        assert!(run(&bytes, "other.zip").is_err());
        assert_eq!(install.previous()?, "");
        fs::write(old.join(edition.launcher()), "@echo version1 %1\r\n")?;
        let launch = || -> Result<String> {
            let output = Command::new("cmd.exe")
                .current_dir(&src)
                .args(["/d", "/c", edition.launcher(), "probe"])
                .output()?;
            Ok(String::from_utf8(output.stdout)?.trim().to_owned())
        };
        assert_eq!(launch()?, "version1 probe");
        run(&bytes, &name)?;
        match edition {
            Edition::Cli => assert_eq!(launch()?, "version2 probe"),
            Edition::Desktop => assert_eq!(
                fs::read_to_string(install.restart_dir("2.0.0")?.join("Install-Orbit.cmd"))?,
                "@echo version2 %1\r\n"
            ),
        }
        assert!(install.restart_dir("1.0.0").is_err());
        assert!(install.restart_dir("2.0.0")?.starts_with(src.join("versions")));
        assert!(install.previous().is_err());
        let active = fs::read_to_string(&launcher)?
            .split('\\')
            .nth(1)
            .unwrap()
            .to_string();
        let updated = Install {
            root: src.clone(),
            edition,
            active,
        };
        assert_eq!(updated.previous()?, "1.0.0");
        updated.switch(&updated.previous()?)?;
        assert_eq!(updated.restart_dir("1.0.0")?, old);
        assert!(install.restart_dir("2.0.0").is_err());
        assert_eq!(launch()?, "version1 probe");
        assert_eq!(label(&install.previous()?)?, "2.0.0");
    }
    Ok(())
}
