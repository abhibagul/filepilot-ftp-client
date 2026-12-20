//! Files copied in Explorer, to paste them into a pane (Windows).
//!
//! Explorer puts copied files on the clipboard as a file list (CF_HDROP).
//! The clipboard's sequence number changes with every copy anywhere, so the
//! window can tell whether Explorer or FilePilot copied last.

/// The files on the clipboard (copied in Explorer), if any.
#[tauri::command]
pub fn clipboard_files() -> Vec<String> {
    #[cfg(windows)]
    {
        win::files()
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

/// Changes whenever anything is copied, anywhere.
#[tauri::command]
pub fn clipboard_sequence() -> u32 {
    #[cfg(windows)]
    {
        unsafe { windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber() }
    }
    #[cfg(not(windows))]
    {
        0
    }
}

#[cfg(windows)]
mod win {
    use windows_sys::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard};
    use windows_sys::Win32::System::Ole::CF_HDROP;
    use windows_sys::Win32::UI::Shell::{DragQueryFileW, HDROP};

    pub fn files() -> Vec<String> {
        let mut out = Vec::new();
        unsafe {
            if IsClipboardFormatAvailable(CF_HDROP as u32) == 0 || OpenClipboard(std::ptr::null_mut()) == 0 {
                return out;
            }
            let handle = GetClipboardData(CF_HDROP as u32);
            if !handle.is_null() {
                let drop = handle as HDROP;
                let count = DragQueryFileW(drop, u32::MAX, std::ptr::null_mut(), 0);
                for i in 0..count {
                    let len = DragQueryFileW(drop, i, std::ptr::null_mut(), 0) as usize;
                    let mut buf = vec![0u16; len + 1];
                    let got = DragQueryFileW(drop, i, buf.as_mut_ptr(), buf.len() as u32) as usize;
                    out.push(String::from_utf16_lossy(&buf[..got.min(len)]));
                }
            }
            CloseClipboard();
        }
        out
    }
}

#[cfg(all(test, windows))]
mod tests {
    /// Needs a file on the clipboard (run by hand: cargo test -- --ignored).
    #[test]
    #[ignore]
    fn reads_files_copied_in_explorer() {
        let files = super::clipboard_files();
        assert!(files.iter().any(|f| f.to_lowercase().ends_with("win.ini")), "{:?}", files);
    }
}
