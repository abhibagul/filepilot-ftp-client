//! Code and text editors installed on this computer, for "Edit in My Editor".

use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Serialize, Clone)]
pub struct InstalledEditor {
    pub name: String,
    /// Program to start (an .exe, an .app bundle or a command).
    pub path: String,
    /// The program's own icon as a PNG data URL, when it could be read.
    pub icon: Option<String>,
}

fn env_path(var: &str) -> Option<PathBuf> {
    std::env::var_os(var).map(PathBuf::from)
}

/// (name, candidate paths) for Windows.
#[cfg(windows)]
fn candidates() -> Vec<(String, PathBuf)> {
    let local = env_path("LOCALAPPDATA");
    let pf = env_path("ProgramFiles");
    let pf86 = env_path("ProgramFiles(x86)");
    let windir = env_path("WINDIR").unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    let mut out: Vec<(String, PathBuf)> = Vec::new();
    let mut add = |name: &str, base: &Option<PathBuf>, rel: &str| {
        if let Some(b) = base {
            out.push((name.to_string(), b.join(rel)));
        }
    };
    add("Visual Studio Code", &local, r"Programs\Microsoft VS Code\Code.exe");
    add("Visual Studio Code", &pf, r"Microsoft VS Code\Code.exe");
    add("VS Code Insiders", &local, r"Programs\Microsoft VS Code Insiders\Code - Insiders.exe");
    add("VSCodium", &local, r"Programs\VSCodium\VSCodium.exe");
    add("VSCodium", &pf, r"VSCodium\VSCodium.exe");
    add("Cursor", &local, r"Programs\cursor\Cursor.exe");
    add("Windsurf", &local, r"Programs\Windsurf\Windsurf.exe");
    add("Zed", &local, r"Programs\Zed\Zed.exe");
    add("Notepad++", &pf, r"Notepad++\notepad++.exe");
    add("Notepad++", &pf86, r"Notepad++\notepad++.exe");
    add("Sublime Text", &pf, r"Sublime Text\sublime_text.exe");
    add("Sublime Text", &pf, r"Sublime Text 3\sublime_text.exe");
    // JetBrains IDEs: Program Files\JetBrains\<IDE version>\bin\<ide>64.exe
    for base in [&pf, &local.as_ref().map(|l| l.join("Programs"))] {
        let Some(root) = base.as_ref().map(|b| b.join("JetBrains")) else { continue };
        let Ok(dirs) = std::fs::read_dir(&root) else { continue };
        for d in dirs.flatten() {
            let bin = d.path().join("bin");
            let Ok(files) = std::fs::read_dir(&bin) else { continue };
            for f in files.flatten() {
                let p = f.path();
                let file = p.file_name().and_then(|n| n.to_str()).unwrap_or("").to_lowercase();
                if file.ends_with("64.exe") && !file.starts_with("fsnotifier") && !file.starts_with("elevator") && !file.contains("restarter") {
                    out.push((d.file_name().to_string_lossy().to_string(), p));
                }
            }
        }
    }
    out.push(("Notepad".to_string(), windir.join("notepad.exe")));
    out
}

#[cfg(target_os = "macos")]
fn candidates() -> Vec<(String, PathBuf)> {
    let mut roots = vec![PathBuf::from("/Applications")];
    if let Some(h) = dirs::home_dir() {
        roots.push(h.join("Applications"));
    }
    let apps = [
        "Visual Studio Code", "Visual Studio Code - Insiders", "VSCodium", "Cursor", "Windsurf", "Zed", "Sublime Text",
        "BBEdit", "Nova", "CotEditor", "TextMate", "PhpStorm", "WebStorm", "PyCharm", "IntelliJ IDEA", "TextEdit",
    ];
    let mut out = Vec::new();
    for app in apps {
        for r in &roots {
            out.push((app.to_string(), r.join(format!("{}.app", app))));
        }
    }
    out.push(("TextEdit".to_string(), PathBuf::from("/System/Applications/TextEdit.app")));
    out
}

#[cfg(not(any(windows, target_os = "macos")))]
fn candidates() -> Vec<(String, PathBuf)> {
    let commands = [
        ("Visual Studio Code", "code"), ("VSCodium", "codium"), ("Cursor", "cursor"), ("Zed", "zed"), ("Sublime Text", "subl"),
        ("Kate", "kate"), ("GNOME Text Editor", "gnome-text-editor"), ("gedit", "gedit"), ("Mousepad", "mousepad"),
        ("Pluma", "pluma"), ("Xed", "xed"),
    ];
    let paths: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    let mut out = Vec::new();
    for (name, cmd) in commands {
        for dir in &paths {
            out.push((name.to_string(), dir.join(cmd)));
        }
    }
    out
}

#[cfg(windows)]
fn encode_png(rgba: &[u8], w: u32, h: u32) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, w, h);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut writer = enc.write_header().ok()?;
        writer.write_image_data(rgba).ok()?;
    }
    Some(out)
}

/// The program's icon as a PNG data URL (Windows), else None.
#[cfg(windows)]
pub(crate) fn icon_of(path: &Path) -> Option<String> {
    use base64::Engine;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Graphics::Gdi::{
        CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    };
    use windows_sys::Win32::UI::Shell::{SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON};
    use windows_sys::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, ICONINFO};

    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    // SAFETY: plain Win32 calls; every handle obtained is released below.
    unsafe {
        let mut info: SHFILEINFOW = std::mem::zeroed();
        if SHGetFileInfoW(wide.as_ptr(), 0, &mut info, std::mem::size_of::<SHFILEINFOW>() as u32, SHGFI_ICON | SHGFI_LARGEICON) == 0 || info.hIcon.is_null() {
            return None;
        }
        let mut ii: ICONINFO = std::mem::zeroed();
        let ok = GetIconInfo(info.hIcon, &mut ii) != 0;
        let mut result = None;
        if ok && !ii.hbmColor.is_null() {
            let mut bm: BITMAP = std::mem::zeroed();
            GetObjectW(ii.hbmColor as _, std::mem::size_of::<BITMAP>() as i32, &mut bm as *mut _ as *mut _);
            let (w, h) = (bm.bmWidth, bm.bmHeight);
            if w > 0 && h > 0 && w <= 256 && h <= 256 {
                let mut bmi: BITMAPINFO = std::mem::zeroed();
                bmi.bmiHeader = BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w,
                    biHeight: -h, // top-down rows
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB,
                    ..std::mem::zeroed()
                };
                let mut buf = vec![0u8; (w * h * 4) as usize];
                let dc = CreateCompatibleDC(std::ptr::null_mut());
                let lines = GetDIBits(dc, ii.hbmColor, 0, h as u32, buf.as_mut_ptr() as *mut _, &mut bmi, DIB_RGB_COLORS);
                DeleteDC(dc);
                if lines == h {
                    // BGRA → RGBA. Icons without alpha get it from being drawn: treat all-zero alpha as opaque.
                    let has_alpha = buf.chunks_exact(4).any(|p| p[3] != 0);
                    for p in buf.chunks_exact_mut(4) {
                        p.swap(0, 2);
                        if !has_alpha {
                            p[3] = 255;
                        }
                    }
                    if let Some(png_bytes) = encode_png(&buf, w as u32, h as u32) {
                        result = Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(&png_bytes)));
                    }
                }
            }
        }
        if ok {
            if !ii.hbmColor.is_null() {
                DeleteObject(ii.hbmColor as _);
            }
            if !ii.hbmMask.is_null() {
                DeleteObject(ii.hbmMask as _);
            }
        }
        DestroyIcon(info.hIcon);
        result
    }
}

#[cfg(not(windows))]
pub(crate) fn icon_of(_path: &Path) -> Option<String> {
    None
}

/// Editors found on this computer (each program once).
#[tauri::command]
pub async fn detect_editors() -> Result<Vec<InstalledEditor>, String> {
    tokio::task::spawn_blocking(|| {
        let mut seen = std::collections::HashSet::new();
        let mut out = Vec::new();
        for (name, path) in candidates() {
            if !path.exists() {
                continue;
            }
            let key = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
            if !seen.insert(key) || out.iter().any(|e: &InstalledEditor| e.name == name) {
                continue;
            }
            out.push(InstalledEditor { name, icon: icon_of(&path), path: path.to_string_lossy().to_string() });
        }
        out
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn finds_editors_on_this_computer() {
        let found = detect_editors().await.unwrap();
        for e in &found {
            println!("{} -> {} (icon: {} bytes)", e.name, e.path, e.icon.as_ref().map(|i| i.len()).unwrap_or(0));
            // FP_ICON_DIR=<folder> saves the icons to look at them.
            if let (Ok(dir), Some(icon)) = (std::env::var("FP_ICON_DIR"), e.icon.as_ref()) {
                use base64::Engine;
                let data = base64::engine::general_purpose::STANDARD.decode(icon.trim_start_matches("data:image/png;base64,")).unwrap();
                std::fs::write(std::path::Path::new(&dir).join(format!("{}.png", e.name)), data).unwrap();
            }
        }
        #[cfg(windows)]
        {
            let notepad = found.iter().find(|e| e.name == "Notepad").expect("Notepad is part of Windows");
            assert!(notepad.icon.as_deref().is_some_and(|i| i.starts_with("data:image/png;base64,")));
        }
    }
}
