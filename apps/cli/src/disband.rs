#[cfg(windows)]
fn secret() -> Result<String, String> {
    use std::io::{self, IsTerminal};
    use windows_sys::Win32::{Foundation::HANDLE, System::Console::*};
    struct Echo(HANDLE, u32);
    impl Drop for Echo {
        fn drop(&mut self) {
            unsafe {
                SetConsoleMode(self.0, self.1);
            }
            eprintln!();
        }
    }
    let stdin = io::stdin();
    if !stdin.is_terminal() {
        return Err("Run disband-key set in an interactive terminal".into());
    }
    // Change only our console input, restoring the original mode on errors too.
    let _guard = unsafe {
        let handle = GetStdHandle(STD_INPUT_HANDLE);
        let mut mode = 0;
        if GetConsoleMode(handle, &mut mode) == 0
            || SetConsoleMode(handle, mode & !(ENABLE_ECHO_INPUT | ENABLE_PROCESSED_INPUT)) == 0
        {
            return Err("Cannot disable terminal echo".into());
        }
        Echo(handle, mode)
    };
    eprint!("Disband key (hidden; replaces the current Windows credential): ");
    let mut key = String::new();
    stdin.read_line(&mut key).map_err(|_| "Cannot read key")?;
    key.truncate(key.trim_end_matches(['\r', '\n']).len());
    Ok(key)
}

pub fn run(args: &[String]) -> Result<(), String> {
    let (action, key) = match args {
        [s] if s == "status" => ("status", None),
        #[cfg(windows)]
        [s] if s == "set" => ("save", Some(secret()?)),
        _ => return Err("Usage: reidom disband-key status | set".into()),
    };
    let present = reidom_host::disband::credential(action, key)?;
    println!("{}", serde_json::json!({"configured":present}));
    Ok(())
}
