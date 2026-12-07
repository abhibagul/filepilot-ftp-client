//! Password-based file encryption.
//!
//! Format v2 (written now):
//!   header = MAGIC(8) ‖ iterations u32 LE ‖ salt(16) ‖ nonce prefix(8)
//!   then chunks of `len u32 LE ‖ AES-256-GCM(chunk)`, at most 1 MiB of
//!   plaintext each. Chunk *i* uses nonce = prefix ‖ i (u32 BE) and
//!   AAD = header ‖ last-flag, so reordering, truncating or appending chunks
//!   is detected. Key = PBKDF2-HMAC-SHA256(password, salt, iterations).
//!
//! Format v1 (legacy, still decrypted): nonce(12) ‖ AES-256-GCM(whole file)
//! with key = SHA-256(password) — unsalted and fast to brute force.

use aes_gcm::{aead::Aead, aead::Payload, Aes256Gcm, Key, KeyInit, Nonce};
use rand::RngCore;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};

const MAGIC: &[u8; 8] = b"FPENC2\0\0";
const ITERATIONS: u32 = 600_000;
const CHUNK: usize = 1024 * 1024;
const HEADER_LEN: usize = 8 + 4 + 16 + 8;

fn temp_path_for(dest: &str) -> PathBuf {
    let mut p = PathBuf::from(dest);
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "output".to_string());
    p.set_file_name(format!(".{}.filepilot-tmp", name));
    p
}

/// Write to a temp file next to `dest`, then move it into place, so a failed
/// run (wrong password, corrupt input) never leaves a partial output file.
fn write_atomically(dest: &str, f: impl FnOnce(&mut BufWriter<File>) -> Result<(), String>) -> Result<(), String> {
    if dest.is_empty() {
        return Err("No destination file given".to_string());
    }
    let tmp = temp_path_for(dest);
    let result = (|| {
        let file = File::create(&tmp).map_err(|e| format!("Failed to create destination file: {}", e))?;
        let mut out = BufWriter::new(file);
        f(&mut out)?;
        out.flush().map_err(|e| format!("Failed to write output: {}", e))?;
        out.get_ref().sync_all().map_err(|e| format!("Failed to write output: {}", e))?;
        Ok(())
    })();
    match result {
        Ok(()) => {
            if Path::new(dest).exists() {
                let _ = std::fs::remove_file(dest);
            }
            std::fs::rename(&tmp, dest).map_err(|e| {
                let _ = std::fs::remove_file(&tmp);
                format!("Failed to move output into place: {}", e)
            })
        }
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            Err(e)
        }
    }
}

fn chunk_nonce(prefix: &[u8; 8], index: u32) -> [u8; 12] {
    let mut n = [0u8; 12];
    n[..8].copy_from_slice(prefix);
    n[8..].copy_from_slice(&index.to_be_bytes());
    n
}

fn aad(header: &[u8], last: bool) -> Vec<u8> {
    let mut a = header.to_vec();
    a.push(last as u8);
    a
}

/// Read until `buf` is full or EOF; returns the bytes read.
fn read_full(r: &mut impl Read, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut filled = 0;
    while filled < buf.len() {
        match r.read(&mut buf[filled..]) {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(filled)
}

fn encrypt_stream(input: &mut impl Read, out: &mut impl Write, password: &str) -> Result<(), String> {
    let mut salt = [0u8; 16];
    let mut prefix = [0u8; 8];
    rand::thread_rng().fill_bytes(&mut salt);
    rand::thread_rng().fill_bytes(&mut prefix);

    let mut header = Vec::with_capacity(HEADER_LEN);
    header.extend_from_slice(MAGIC);
    header.extend_from_slice(&ITERATIONS.to_le_bytes());
    header.extend_from_slice(&salt);
    header.extend_from_slice(&prefix);
    out.write_all(&header).map_err(|e| e.to_string())?;

    let key = filepilot_core::credentials::crypto::derive_key_with_iterations(password, &salt, ITERATIONS);
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key));

    // Read one chunk ahead so the last chunk can be flagged.
    let mut current = vec![0u8; CHUNK];
    let mut next = vec![0u8; CHUNK];
    let mut cur_len = read_full(input, &mut current).map_err(|e| format!("Failed to read source file: {}", e))?;
    let mut index: u32 = 0;
    loop {
        let next_len = if cur_len == CHUNK {
            read_full(input, &mut next).map_err(|e| format!("Failed to read source file: {}", e))?
        } else {
            0
        };
        let last = next_len == 0;
        let ct = cipher
            .encrypt(
                Nonce::from_slice(&chunk_nonce(&prefix, index)),
                Payload { msg: &current[..cur_len], aad: &aad(&header, last) },
            )
            .map_err(|e| format!("AES encryption failed: {}", e))?;
        out.write_all(&(ct.len() as u32).to_le_bytes()).map_err(|e| e.to_string())?;
        out.write_all(&ct).map_err(|e| e.to_string())?;
        if last {
            return Ok(());
        }
        std::mem::swap(&mut current, &mut next);
        cur_len = next_len;
        index = index.checked_add(1).ok_or("File too large")?;
    }
}

fn decrypt_v2(input: &mut impl Read, out: &mut impl Write, password: &str, header: &[u8]) -> Result<(), String> {
    let iterations = u32::from_le_bytes(header[8..12].try_into().unwrap_or_default());
    if iterations == 0 || iterations > 10_000_000 {
        return Err("Encrypted file header is corrupted".to_string());
    }
    let salt = &header[12..28];
    let mut prefix = [0u8; 8];
    prefix.copy_from_slice(&header[28..36]);

    let key = filepilot_core::credentials::crypto::derive_key_with_iterations(password, salt, iterations);
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key));
    decrypt_chunks(input, out, &cipher, &prefix, header).map_err(|(index, e)| {
        if index == 0 && e.starts_with("Decryption failed") {
            "Decryption failed: wrong password or corrupted file".to_string()
        } else {
            e
        }
    })
}

/// Decrypt the chunk sequence. Errors carry the failing chunk index.
fn decrypt_chunks(
    input: &mut impl Read,
    out: &mut impl Write,
    cipher: &Aes256Gcm,
    prefix: &[u8; 8],
    header: &[u8],
) -> Result<(), (u32, String)> {
    let mut index: u32 = 0;
    let fail = |i: u32, m: &str| (i, m.to_string());
    let mut len_buf = [0u8; 4];
    let mut ct = Vec::with_capacity(CHUNK + 16);
    let mut lookahead: Option<u8> = None;
    loop {
        // Length field (possibly starting with a looked-ahead byte).
        let start = match lookahead.take() {
            Some(b) => {
                len_buf[0] = b;
                1
            }
            None => 0,
        };
        let n = read_full(input, &mut len_buf[start..]).map_err(|e| (index, e.to_string()))? + start;
        if n == 0 {
            return Err(fail(index, "Encrypted file is truncated"));
        }
        if n != 4 {
            return Err(fail(index, "Encrypted file is corrupted"));
        }
        let len = u32::from_le_bytes(len_buf) as usize;
        if len < 16 || len > CHUNK + 16 {
            return Err(fail(index, "Encrypted file is corrupted"));
        }
        ct.resize(len, 0);
        if read_full(input, &mut ct).map_err(|e| (index, e.to_string()))? != len {
            return Err(fail(index, "Encrypted file is truncated"));
        }
        let mut peek = [0u8; 1];
        let last = read_full(input, &mut peek).map_err(|e| (index, e.to_string()))? == 0;
        let plain = cipher
            .decrypt(Nonce::from_slice(&chunk_nonce(prefix, index)), Payload { msg: &ct, aad: &aad(header, last) })
            .map_err(|_| fail(index, "Decryption failed: the file is corrupted or was modified"))?;
        out.write_all(&plain).map_err(|e| (index, format!("Failed to write decrypted data: {}", e)))?;
        if last {
            return Ok(());
        }
        lookahead = Some(peek[0]);
        index = index.checked_add(1).ok_or_else(|| fail(index, "Encrypted file is corrupted"))?;
    }
}

fn decrypt_legacy(data: &[u8], out: &mut impl Write, password: &str) -> Result<(), String> {
    if data.len() < 12 + 16 {
        return Err("Encrypted file is too short (corrupted or not encrypted by FilePilot)".to_string());
    }
    let (nonce_bytes, ciphertext) = data.split_at(12);
    let key_bytes = Sha256::digest(password.as_bytes());
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key_bytes));
    let plaintext = cipher
        .decrypt(Nonce::from_slice(nonce_bytes), ciphertext)
        .map_err(|_| "Decryption failed: wrong password or corrupted file".to_string())?;
    out.write_all(&plaintext).map_err(|e| format!("Failed to write decrypted data: {}", e))
}

#[tauri::command]
pub async fn encrypt_file(src_path: String, dest_path: String, password: String) -> Result<(), String> {
    if password.is_empty() {
        return Err("A password is required".to_string());
    }
    if same_file(&src_path, &dest_path) {
        return Err("Choose a different destination than the source file".to_string());
    }
    tokio::task::spawn_blocking(move || {
        let file = File::open(&src_path).map_err(|e| format!("Failed to open source file: {}", e))?;
        let mut input = BufReader::new(file);
        write_atomically(&dest_path, |out| encrypt_stream(&mut input, out, &password))
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?
}

#[tauri::command]
pub async fn decrypt_file(src_path: String, dest_path: String, password: String) -> Result<(), String> {
    if same_file(&src_path, &dest_path) {
        return Err("Choose a different destination than the encrypted file".to_string());
    }
    tokio::task::spawn_blocking(move || {
        let file = File::open(&src_path).map_err(|e| format!("Failed to open encrypted file: {}", e))?;
        let mut input = BufReader::new(file);
        let mut header = [0u8; HEADER_LEN];
        let n = read_full(&mut input, &mut header).map_err(|e| format!("Failed to read encrypted file: {}", e))?;
        if n == HEADER_LEN && &header[..8] == MAGIC {
            write_atomically(&dest_path, |out| decrypt_v2(&mut input, out, &password, &header))
        } else {
            // Legacy format: the whole file is one GCM message.
            let mut data = header[..n].to_vec();
            input.read_to_end(&mut data).map_err(|e| format!("Failed to read encrypted file: {}", e))?;
            write_atomically(&dest_path, |out| decrypt_legacy(&data, out, &password))
        }
    })
    .await
    .map_err(|e| format!("Task execution failed: {}", e))?
}

fn same_file(a: &str, b: &str) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => a == b,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn roundtrip(len: usize) {
        let data: Vec<u8> = (0..len).map(|i| (i * 31 % 251) as u8).collect();
        let mut enc = Vec::new();
        encrypt_stream(&mut &data[..], &mut enc, "pw").unwrap();
        let (header, rest) = enc.split_at(HEADER_LEN);
        let mut dec = Vec::new();
        decrypt_v2(&mut &rest[..], &mut dec, "pw", header).unwrap();
        assert_eq!(dec, data);

        let mut bad = Vec::new();
        assert!(decrypt_v2(&mut &rest[..], &mut bad, "wrong", header).is_err());

        if len > CHUNK {
            // Dropping the last chunk must be detected.
            let first_len = u32::from_le_bytes(rest[..4].try_into().unwrap()) as usize;
            let truncated = &rest[..4 + first_len];
            let mut out = Vec::new();
            assert!(decrypt_v2(&mut &truncated[..], &mut out, "pw", header).is_err());
        }
    }

    #[test]
    fn file_roundtrips() {
        roundtrip(0);
        roundtrip(10);
        roundtrip(CHUNK);
        roundtrip(CHUNK * 2 + 7);
    }
}
