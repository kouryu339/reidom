use anyhow::{ensure, Context, Result};
use reidom_host::updates::portable::desktop_restart_dir;
use std::{
    io::{Read, Write},
    process::{ChildStdin, Command, Stdio},
    sync::Mutex,
};

const HELPER: &str = "--finish-portable-update";
const VERSION: &str = env!("CARGO_PKG_VERSION");
// Owned until process exit: EOF releases the helper only after shutdown, not
// when the window disappears. An empty pipe cancels a failed close.
static HANDOFF: Mutex<Option<(ChildStdin, String)>> = Mutex::new(None);

pub fn schedule(target: &str, close: impl FnOnce() -> tauri::Result<()>) -> Result<()> {
    desktop_restart_dir(VERSION, target)?;
    let mut handoff = HANDOFF.try_lock().map_err(|_| anyhow::anyhow!("Restart busy"))?;
    ensure!(handoff.is_none(), "Restart already pending");
    let mut child = Command::new(std::env::current_exe()?)
        .arg(HELPER)
        .env_remove("REIDOM_MCP_TOKEN")
        .stdin(Stdio::piped())
        .spawn()?;
    let pipe = child.stdin.take().context("No restart pipe")?;
    *handoff = Some((pipe, target.to_owned()));
    drop(handoff);
    if let Err(error) = close() {
        HANDOFF.lock().unwrap().take();
        return Err(error.into());
    }
    Ok(())
}

pub fn confirm() {
    let mut handoff = HANDOFF.lock().unwrap();
    if let Some((pipe, target)) = handoff.as_mut() {
        if let Err(error) = pipe.write_all(target.as_bytes()) {
            eprintln!("Reidom restart confirmation: {error}");
        }
        target.clear();
    }
}

pub fn run_helper() -> bool {
    if std::env::args_os().nth(1).as_deref() != Some(std::ffi::OsStr::new(HELPER)) {
        return false;
    }
    if let Err(error) = finish() {
        eprintln!("Reidom update: {error:#}");
    }
    true
}

fn finish() -> Result<()> {
    let mut target = String::new();
    std::io::stdin().take(128).read_to_string(&mut target)?;
    if target.is_empty() { return Ok(()); }
    let dir = desktop_restart_dir(VERSION, &target)?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let cmd = std::path::PathBuf::from(std::env::var_os("SystemRoot").context("Missing Windows root")?)
            .join("System32").join("cmd.exe");
        let status = Command::new(cmd).args(["/d", "/c", r".\Start-Reidom.cmd"])
            .stdin(Stdio::null())
            .current_dir(dir).creation_flags(0x08000000).status()?;
        ensure!(status.success(), "Start-Reidom.cmd failed: {status}");
    }
    Ok(())
}
