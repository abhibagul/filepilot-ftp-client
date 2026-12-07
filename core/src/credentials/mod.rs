/// Credential management using the OS keychain.
///
/// All passwords and secrets are stored in the platform-native credential store:
/// - macOS: Keychain
/// - Windows: Credential Manager
/// - Linux: Secret Service (GNOME Keyring, KWallet, etc.)
///
/// This module provides a thin wrapper over the `keyring` crate.

pub mod crypto;

const SERVICE_NAME: &str = "com.filepilot.credentials";

/// Windows Credential Manager caps a secret at 2560 bytes (stored as
/// UTF-16), which SSH private keys, service-account JSON or master-password
/// encrypted blobs can exceed. Longer secrets are split over several entries:
/// the main entry then holds `CHUNK_MARKER` + the part count.
const CHUNK_CHARS: usize = 600;
const CHUNK_MARKER: &str = "\u{1}fp-chunked:";

fn entry(id: &str) -> Result<keyring::Entry, crate::error::FilePilotError> {
    keyring::Entry::new(SERVICE_NAME, id)
        .map_err(|e| crate::error::FilePilotError::Credential(format!("keyring entry: {}", e)))
}

fn part_id(credential_id: &str, index: usize) -> String {
    format!("{}#part{}", credential_id, index)
}

fn set_raw(id: &str, value: &str) -> Result<(), crate::error::FilePilotError> {
    entry(id)?
        .set_password(value)
        .map_err(|e| crate::error::FilePilotError::Credential(format!("store: {}", e)))
}

fn get_raw(id: &str) -> Result<String, crate::error::FilePilotError> {
    entry(id)?
        .get_password()
        .map_err(|e| crate::error::FilePilotError::Credential(format!("retrieve: {}", e)))
}

fn chunk_count(main_value: &str) -> Option<usize> {
    main_value.strip_prefix(CHUNK_MARKER).and_then(|n| n.parse().ok())
}

fn delete_parts(credential_id: &str, count: usize) {
    for i in 0..count {
        if let Ok(e) = entry(&part_id(credential_id, i)) {
            let _ = e.delete_credential();
        }
    }
}

/// Store a credential in the OS keychain.
pub fn store_credential(credential_id: &str, secret: &str) -> Result<(), crate::error::FilePilotError> {
    // Drop parts of a previous, longer value.
    if let Some(old) = get_raw(credential_id).ok().as_deref().and_then(chunk_count) {
        delete_parts(credential_id, old);
    }

    let chars: Vec<char> = secret.chars().collect();
    if chars.len() <= CHUNK_CHARS {
        return set_raw(credential_id, secret);
    }
    let parts: Vec<String> = chars.chunks(CHUNK_CHARS).map(|c| c.iter().collect()).collect();
    for (i, part) in parts.iter().enumerate() {
        if let Err(e) = set_raw(&part_id(credential_id, i), part) {
            delete_parts(credential_id, i);
            return Err(e);
        }
    }
    set_raw(credential_id, &format!("{}{}", CHUNK_MARKER, parts.len()))
}

/// Retrieve a credential from the OS keychain.
pub fn get_credential(credential_id: &str) -> Result<String, crate::error::FilePilotError> {
    let main = get_raw(credential_id)?;
    match chunk_count(&main) {
        None => Ok(main),
        Some(count) => {
            let mut out = String::new();
            for i in 0..count {
                out.push_str(&get_raw(&part_id(credential_id, i))?);
            }
            Ok(out)
        }
    }
}

/// Delete a credential from the OS keychain.
pub fn delete_credential(credential_id: &str) -> Result<(), crate::error::FilePilotError> {
    if let Some(count) = get_raw(credential_id).ok().as_deref().and_then(chunk_count) {
        delete_parts(credential_id, count);
    }
    entry(credential_id)?
        .delete_credential()
        .map_err(|e| crate::error::FilePilotError::Credential(format!("delete: {}", e)))
}

/// Check if a credential exists in the OS keychain.
pub fn credential_exists(credential_id: &str) -> bool {
    let Ok(entry) = keyring::Entry::new(SERVICE_NAME, credential_id) else {
        return false;
    };
    entry.get_password().is_ok()
}
