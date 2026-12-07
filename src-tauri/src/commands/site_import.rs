//! Help importing sites from other clients that keep them in the Windows
//! registry (WinSCP by default, PuTTY, KiTTY).

/// Export the saved sessions of `app` ("winscp", "putty" or "kitty") from the
/// current user's registry, as the text of a .reg file. `None` when the
/// program has no saved sessions (or on other systems).
#[tauri::command]
pub async fn export_registry_sessions(app: String) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        // Only these fixed keys can be read.
        let key = match app.as_str() {
            "winscp" => r"HKCU\Software\Martin Prikryl\WinSCP 2\Sessions",
            "putty" => r"HKCU\Software\SimonTatham\PuTTY\Sessions",
            "kitty" => r"HKCU\Software\9bis.com\KiTTY\Sessions",
            _ => return Err(format!("Unknown program: {}", app)),
        };
        tokio::task::spawn_blocking(move || export_key(key))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(None)
    }
}

#[cfg(windows)]
fn export_key(key: &str) -> Result<Option<String>, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let tmp = std::env::temp_dir().join(format!("filepilot-reg-{}.reg", uuid::Uuid::new_v4()));
    let status = std::process::Command::new("reg")
        .arg("export")
        .arg(key)
        .arg(&tmp)
        .arg("/y")
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map_err(|e| format!("Could not run reg.exe: {}", e))?;
    if !status.success() {
        let _ = std::fs::remove_file(&tmp);
        return Ok(None); // the key does not exist
    }
    let bytes = std::fs::read(&tmp).map_err(|e| e.to_string());
    let _ = std::fs::remove_file(&tmp);
    Ok(Some(decode_utf16(&bytes?)))
}

/// reg.exe writes UTF-16LE with a byte order mark.
#[cfg(windows)]
fn decode_utf16(bytes: &[u8]) -> String {
    let body = bytes.strip_prefix(&[0xff, 0xfe]).unwrap_or(bytes);
    let units: Vec<u16> = body.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    String::from_utf16_lossy(&units)
}
