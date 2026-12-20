//! The drives of this computer, for the panes' menu: their names, kinds and
//! how full they are.

use serde::Serialize;

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct DriveInfo {
    /// Where it is opened: "C:\\", "/", "/Volumes/Backup".
    pub path: String,
    /// What it is called: "Windows (C:)", "Backup".
    pub label: String,
    /// "fixed", "removable", "network", "cdrom" or "other".
    pub kind: String,
    pub total: Option<u64>,
    pub free: Option<u64>,
}

#[cfg(windows)]
fn list() -> Vec<DriveInfo> {
    use windows_sys::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW};
    const REMOVABLE: u32 = 2;
    const FIXED: u32 = 3;
    const REMOTE: u32 = 4;
    const CDROM: u32 = 5;
    let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let mask = unsafe { GetLogicalDrives() };
    let mut out = Vec::new();
    for i in 0..26u32 {
        if mask & (1 << i) == 0 {
            continue;
        }
        let letter = (b'A' + i as u8) as char;
        let root = format!("{}:\\", letter);
        let w = wide(&root);
        let kind = match unsafe { GetDriveTypeW(w.as_ptr()) } {
            FIXED => "fixed",
            REMOVABLE => "removable",
            REMOTE => "network",
            CDROM => "cdrom",
            _ => "other",
        };
        let mut name = [0u16; 261];
        let has_media = unsafe {
            GetVolumeInformationW(w.as_ptr(), name.as_mut_ptr(), name.len() as u32, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), 0)
        } != 0;
        // An empty card reader or DVD drive: nothing to open.
        if !has_media && (kind == "removable" || kind == "cdrom") {
            continue;
        }
        let volume = String::from_utf16_lossy(&name[..name.iter().position(|&c| c == 0).unwrap_or(0)]);
        let (mut free, mut total) = (0u64, 0u64);
        let sized = unsafe { GetDiskFreeSpaceExW(w.as_ptr(), &mut free, &mut total, std::ptr::null_mut()) } != 0;
        let fallback = match kind {
            "removable" => "USB drive",
            "network" => "Network drive",
            "cdrom" => "CD / DVD",
            _ => "Local disk",
        };
        out.push(DriveInfo {
            path: root,
            label: format!("{} ({}:)", if volume.trim().is_empty() { fallback } else { volume.trim() }, letter),
            kind: kind.into(),
            total: sized.then_some(total),
            free: sized.then_some(free),
        });
    }
    out
}

#[cfg(unix)]
fn space(path: &str) -> (Option<u64>, Option<u64>) {
    let Ok(c) = std::ffi::CString::new(path) else { return (None, None) };
    let mut s: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c.as_ptr(), &mut s) } != 0 {
        return (None, None);
    }
    let block = s.f_frsize as u64;
    (Some(s.f_blocks as u64 * block), Some(s.f_bavail as u64 * block))
}

#[cfg(unix)]
fn list() -> Vec<DriveInfo> {
    let mut out = Vec::new();
    let mut add = |path: String, label: String, kind: &str| {
        let (total, free) = space(&path);
        out.push(DriveInfo { path, label, kind: kind.into(), total, free });
    };
    add("/".into(), if cfg!(target_os = "macos") { "Macintosh HD".into() } else { "System (/)".into() }, "fixed");
    // Other disks, USB sticks and shares, where the system mounts them.
    let user = std::env::var("USER").unwrap_or_default();
    let roots: Vec<String> = if cfg!(target_os = "macos") {
        vec!["/Volumes".into()]
    } else {
        vec![format!("/media/{}", user), format!("/run/media/{}", user), "/mnt".into()]
    };
    for root in roots {
        let Ok(rd) = std::fs::read_dir(&root) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            // macOS lists the system disk itself in /Volumes too (a link to /).
            if std::fs::read_link(&p).map(|t| t == std::path::Path::new("/")).unwrap_or(false) || !p.is_dir() {
                continue;
            }
            let name = e.file_name().to_string_lossy().to_string();
            add(p.to_string_lossy().to_string(), name, if root == "/mnt" { "other" } else { "removable" });
        }
    }
    out
}

#[tauri::command]
pub async fn drive_details() -> Vec<DriveInfo> {
    tokio::task::spawn_blocking(list).await.unwrap_or_default()
}

#[cfg(test)]
mod tests {
    #[test]
    fn lists_at_least_the_system_drive() {
        let drives = super::list();
        assert!(!drives.is_empty());
        let first = &drives[0];
        assert!(first.total.unwrap_or(0) > 0 && first.free.unwrap_or(0) <= first.total.unwrap_or(0), "{:?}", first);
    }
}
