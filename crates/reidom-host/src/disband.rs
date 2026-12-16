#[cfg(windows)]
mod vault {
    use std::ptr;
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_NOT_FOUND};
    use windows_sys::Win32::Security::Credentials::{
        CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE,
        CRED_TYPE_GENERIC,
    };

    pub fn change(target: &str, action: &str, key: Option<String>) -> Result<bool, String> {
        let mut name: Vec<u16> = target.encode_utf16().chain([0]).collect();
        let failed = || "Credential store unavailable".to_string();
        // The target and blob buffers live until the corresponding synchronous call returns.
        unsafe {
            match action {
                "status" => {
                    let mut credential = ptr::null_mut();
                    if CredReadW(name.as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) != 0 {
                        CredFree(credential.cast());
                        Ok(true)
                    } else if GetLastError() == ERROR_NOT_FOUND {
                        Ok(false)
                    } else {
                        Err(failed())
                    }
                }
                "remove" => {
                    if CredDeleteW(name.as_ptr(), CRED_TYPE_GENERIC, 0) != 0
                        || GetLastError() == ERROR_NOT_FOUND
                    {
                        Ok(false)
                    } else {
                        Err(failed())
                    }
                }
                "save" => {
                    let mut secret = key.unwrap_or_default().into_bytes();
                    if !(1..=2048).contains(&secret.len())
                        || !secret.iter().all(u8::is_ascii_graphic)
                    {
                        return Err("Invalid key".into());
                    }
                    let entry = CREDENTIALW {
                        Type: CRED_TYPE_GENERIC,
                        TargetName: name.as_mut_ptr(),
                        CredentialBlob: secret.as_mut_ptr(),
                        CredentialBlobSize: secret.len() as u32,
                        Persist: CRED_PERSIST_LOCAL_MACHINE,
                        ..Default::default()
                    };
                    let saved = CredWriteW(&entry, 0);
                    secret.fill(0);
                    if saved == 0 {
                        Err(failed())
                    } else {
                        Ok(true)
                    }
                }
                _ => Err("Unknown operation".into()),
            }
        }
    }
}

pub fn credential(action: &str, key: Option<String>) -> Result<bool, String> {
    #[cfg(windows)]
    return vault::change("Reidom/Disband", action, key);
    #[cfg(not(windows))]
    Err("Windows Credential Manager required".into())
}

#[cfg(all(test, windows))]
#[test]
fn private_credential_roundtrip() {
    let id = format!("Reidom/Test/{}", uuid::Uuid::new_v4());
    assert!(!vault::change(&id, "status", None).unwrap());
    assert!(vault::change(&id, "save", Some("fixture-token".into())).unwrap());
    assert!(vault::change(&id, "status", None).unwrap());
    assert!(vault::change(&id, "save", Some("fixture-replaced".into())).unwrap());
    assert!(vault::change(&id, "save", Some("bad\nkey".into())).is_err());
    assert!(!vault::change(&id, "remove", None).unwrap());
    assert!(!vault::change(&id, "status", None).unwrap());
}
