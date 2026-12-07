//! Master-password encryption for stored credentials.
//!
//! Format v2 (current): `v2$` + hex(salt[16] ‖ nonce[12] ‖ AES-256-GCM ciphertext),
//! key = PBKDF2-HMAC-SHA256(password, salt, 600 000 iterations) — the OWASP
//! recommendation. Format v1 (legacy, no prefix) used 10 000 iterations and is
//! still decrypted so existing installations keep working; [`needs_upgrade`]
//! tells callers to re-encrypt such blobs.
//!
//! Deriving a 600k-iteration key takes a noticeable fraction of a second, so
//! derived keys are cached in memory per (password, salt). Within one process
//! all new blobs share a random per-session salt (every blob still gets its own
//! random nonce), so unlocking and connecting cost a single derivation.

use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use pbkdf2::pbkdf2;
use rand::RngCore;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

const V1_ITERATIONS: u32 = 10_000;
const V2_ITERATIONS: u32 = 600_000;
const V2_PREFIX: &str = "v2$";

static SESSION_SALT: OnceLock<[u8; 16]> = OnceLock::new();
static KEY_CACHE: OnceLock<Mutex<HashMap<[u8; 32], [u8; 32]>>> = OnceLock::new();

fn session_salt() -> [u8; 16] {
    *SESSION_SALT.get_or_init(|| {
        let mut salt = [0u8; 16];
        rand::thread_rng().fill_bytes(&mut salt);
        salt
    })
}

fn derive_with(password: &str, salt: &[u8], iterations: u32) -> [u8; 32] {
    // Cache key: hash of everything that determines the derived key, so the
    // password itself is never used as a map key.
    let mut h = Sha256::new();
    h.update(iterations.to_le_bytes());
    h.update((salt.len() as u32).to_le_bytes());
    h.update(salt);
    h.update(password.as_bytes());
    let cache_key: [u8; 32] = h.finalize().into();

    let cache = KEY_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(key) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(&cache_key) {
        return *key;
    }

    let mut key = [0u8; 32];
    pbkdf2::<pbkdf2::hmac::SimpleHmac<Sha256>>(password.as_bytes(), salt, iterations, &mut key)
        .expect("PBKDF2 output length is valid");

    let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
    if guard.len() > 256 {
        guard.clear();
    }
    guard.insert(cache_key, key);
    key
}

/// PBKDF2-HMAC-SHA256 with an explicit iteration count (used by file
/// encryption, whose header records the count).
pub fn derive_key_with_iterations(password: &str, salt: &[u8], iterations: u32) -> [u8; 32] {
    derive_with(password, salt, iterations)
}

/// Legacy (v1) key derivation, kept for compatibility.
pub fn derive_key(password: &str, salt: &[u8]) -> [u8; 32] {
    derive_with(password, salt, V1_ITERATIONS)
}

/// Forget all cached derived keys (call when the vault is locked).
pub fn clear_key_cache() {
    if let Some(cache) = KEY_CACHE.get() {
        cache.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
}

pub fn encrypt(plaintext: &str, password: &str) -> Result<String, String> {
    let salt = session_salt();
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);

    let key = derive_with(password, &salt, V2_ITERATIONS);
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| format!("cipher init error: {}", e))?;
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), plaintext.as_bytes())
        .map_err(|e| format!("encryption error: {}", e))?;

    let mut combined = Vec::with_capacity(16 + 12 + ciphertext.len());
    combined.extend_from_slice(&salt);
    combined.extend_from_slice(&nonce_bytes);
    combined.extend_from_slice(&ciphertext);
    Ok(format!("{}{}", V2_PREFIX, to_hex(&combined)))
}

pub fn decrypt(ciphertext_hex: &str, password: &str) -> Result<String, String> {
    let (iterations, body) = match ciphertext_hex.strip_prefix(V2_PREFIX) {
        Some(rest) => (V2_ITERATIONS, rest),
        None => (V1_ITERATIONS, ciphertext_hex),
    };
    let combined = parse_hex(body.trim()).map_err(|_| "invalid hex format".to_string())?;
    if combined.len() < 16 + 12 + 16 {
        return Err("ciphertext too short".to_string());
    }

    let (salt, rest) = combined.split_at(16);
    let (nonce_bytes, ciphertext) = rest.split_at(12);
    let key = derive_with(password, salt, iterations);

    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| format!("cipher init error: {}", e))?;
    let decrypted_bytes = cipher
        .decrypt(Nonce::from_slice(nonce_bytes), ciphertext)
        .map_err(|_| "decryption failed (wrong master password or corrupted data)".to_string())?;

    String::from_utf8(decrypted_bytes).map_err(|e| format!("invalid utf8 output: {}", e))
}

/// True when a blob uses the legacy format and should be re-encrypted.
pub fn needs_upgrade(ciphertext: &str) -> bool {
    !ciphertext.starts_with(V2_PREFIX)
}

/// Heuristic: does this keychain value look like one of our encrypted blobs
/// (as opposed to a plaintext password stored before a master password existed)?
pub fn looks_encrypted(value: &str) -> bool {
    let body = value.strip_prefix(V2_PREFIX).unwrap_or(value);
    body.len() >= 2 * (16 + 12 + 16) && body.len() % 2 == 0 && body.bytes().all(|b| b.is_ascii_hexdigit())
}

fn to_hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(s, "{:02x}", b);
    }
    s
}

fn parse_hex(hex: &str) -> Result<Vec<u8>, String> {
    if hex.len() % 2 != 0 {
        return Err("Odd length".to_string());
    }
    (0..hex.len())
        .step_by(2)
        .map(|i| {
            hex.get(i..i + 2)
                .ok_or_else(|| "invalid hex".to_string())
                .and_then(|pair| u8::from_str_radix(pair, 16).map_err(|e| e.to_string()))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_v2() {
        let blob = encrypt("s3cret", "master").unwrap();
        assert!(blob.starts_with("v2$"));
        assert!(!needs_upgrade(&blob));
        assert!(looks_encrypted(&blob));
        assert_eq!(decrypt(&blob, "master").unwrap(), "s3cret");
        assert!(decrypt(&blob, "wrong").is_err());
    }

    #[test]
    fn decrypts_legacy_v1() {
        // Build a v1 blob by hand (10k iterations, no prefix).
        let salt = [7u8; 16];
        let nonce = [9u8; 12];
        let key = derive_key("master", &salt);
        let cipher = Aes256Gcm::new_from_slice(&key).unwrap();
        let ct = cipher.encrypt(Nonce::from_slice(&nonce), b"legacy".as_ref()).unwrap();
        let mut combined = salt.to_vec();
        combined.extend_from_slice(&nonce);
        combined.extend_from_slice(&ct);
        let blob = to_hex(&combined);
        assert!(needs_upgrade(&blob));
        assert_eq!(decrypt(&blob, "master").unwrap(), "legacy");
    }

    #[test]
    fn plaintext_is_not_mistaken_for_ciphertext() {
        assert!(!looks_encrypted("hunter2"));
        assert!(!looks_encrypted("deadbeef"));
    }
}
