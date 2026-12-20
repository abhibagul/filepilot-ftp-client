//! sftp:// and ftp:// links opened from elsewhere (a browser, a document).
//!
//! Windows starts FilePilot with the link as its argument: on a first start
//! it waits here until the page asks for it; when FilePilot already runs,
//! the single-instance plugin hands it to the open window (`server-link`).
//! Becoming the program for these links is the user's choice (Settings):
//! it writes per-user registry entries and keeps any handler that was there,
//! putting it back when switched off.

use std::sync::Mutex;

/// The schemes FilePilot can open.
pub const SCHEMES: [&str; 4] = ["sftp", "ftp", "ftps", "ftpes"];

/// A link given on the command line, until the page takes it.
pub struct LaunchLink(pub Mutex<Option<String>>);

/// The first argument that is one of our links.
pub fn link_in<I: IntoIterator<Item = String>>(args: I) -> Option<String> {
    args.into_iter().find(|a| {
        let lower = a.to_ascii_lowercase();
        SCHEMES.iter().any(|s| lower.starts_with(&format!("{}://", s)))
    })
}

/// The link FilePilot was started with, once.
#[tauri::command]
pub fn take_launch_link(state: tauri::State<'_, LaunchLink>) -> Option<String> {
    state.0.lock().ok().and_then(|mut l| l.take())
}

#[derive(serde::Serialize)]
pub struct LinkHandler {
    /// This system can be set from here (Windows).
    pub supported: bool,
    /// FilePilot opens these links now.
    pub registered: bool,
    /// A development build: links open it only while its dev server runs.
    pub dev_build: bool,
}

#[tauri::command]
pub fn link_handler_status() -> LinkHandler {
    #[cfg(windows)]
    {
        LinkHandler { supported: true, registered: win::registered(), dev_build: cfg!(debug_assertions) }
    }
    #[cfg(not(windows))]
    {
        LinkHandler { supported: false, registered: false, dev_build: cfg!(debug_assertions) }
    }
}

#[tauri::command]
pub fn set_link_handler(on: bool) -> Result<LinkHandler, String> {
    #[cfg(windows)]
    {
        if on { win::register()? } else { win::unregister()? }
        Ok(link_handler_status())
    }
    #[cfg(not(windows))]
    {
        let _ = on;
        Err("Only on Windows for now".into())
    }
}

#[cfg(windows)]
mod win {
    use super::SCHEMES;
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    const PREVIOUS: &str = "FilePilotPrevious";

    fn exe() -> Result<String, String> {
        std::env::current_exe().map(|p| p.to_string_lossy().to_string()).map_err(|e| e.to_string())
    }

    fn command_line() -> Result<String, String> {
        Ok(format!("\"{}\" \"%1\"", exe()?))
    }

    fn classes() -> Result<RegKey, String> {
        RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags("Software\\Classes", winreg::enums::KEY_ALL_ACCESS).map_err(|e| e.to_string())
    }

    fn current_command(scheme: &str) -> Option<String> {
        RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(format!("Software\\Classes\\{}\\shell\\open\\command", scheme))
            .ok()?
            .get_value::<String, _>("")
            .ok()
    }

    pub fn registered() -> bool {
        let Ok(ours) = command_line() else { return false };
        SCHEMES.iter().all(|s| current_command(s).as_deref() == Some(ours.as_str()))
    }

    pub fn register() -> Result<(), String> {
        let ours = command_line()?;
        let classes = classes()?;
        for scheme in SCHEMES {
            let previous = current_command(scheme).filter(|c| *c != ours);
            let (key, _) = classes.create_subkey(scheme).map_err(|e| e.to_string())?;
            key.set_value("", &format!("URL:{} link", scheme.to_ascii_uppercase())).map_err(|e| e.to_string())?;
            key.set_value("URL Protocol", &"").map_err(|e| e.to_string())?;
            if let Some(prev) = previous {
                key.set_value(PREVIOUS, &prev).map_err(|e| e.to_string())?;
            }
            let (icon, _) = key.create_subkey("DefaultIcon").map_err(|e| e.to_string())?;
            icon.set_value("", &format!("\"{}\",0", exe()?)).map_err(|e| e.to_string())?;
            let (cmd, _) = key.create_subkey("shell\\open\\command").map_err(|e| e.to_string())?;
            cmd.set_value("", &ours).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn unregister() -> Result<(), String> {
        let ours = command_line()?;
        let classes = classes()?;
        for scheme in SCHEMES {
            if current_command(scheme).as_deref() != Some(ours.as_str()) {
                continue; // Another program took it since: leave it.
            }
            let key = classes.open_subkey_with_flags(scheme, winreg::enums::KEY_ALL_ACCESS).map_err(|e| e.to_string())?;
            match key.get_value::<String, _>(PREVIOUS) {
                Ok(prev) => {
                    // Give it back to the program that had it.
                    let (cmd, _) = key.create_subkey("shell\\open\\command").map_err(|e| e.to_string())?;
                    cmd.set_value("", &prev).map_err(|e| e.to_string())?;
                    let _ = key.delete_value(PREVIOUS);
                    let _ = key.delete_subkey_all("DefaultIcon");
                }
                Err(_) => {
                    drop(key);
                    classes.delete_subkey_all(scheme).map_err(|e| e.to_string())?;
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_a_link_among_the_arguments() {
        let args = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(link_in(args(&["filepilot.exe", "SFTP://h/x"])), Some("SFTP://h/x".into()));
        assert_eq!(link_in(args(&["filepilot.exe", "--flag", "ftpes://u@h"])), Some("ftpes://u@h".into()));
        assert_eq!(link_in(args(&["filepilot.exe", "https://h"])), None);
        assert_eq!(link_in(args(&["filepilot.exe"])), None);
    }
}
