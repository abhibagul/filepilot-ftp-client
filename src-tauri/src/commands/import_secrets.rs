//! Unlocking the passwords other clients saved, when the user imports their
//! sites: FileZilla and WinSCP with a master password, SecureFX/SecureCRT
//! (fixed keys, or a configuration passphrase) and Cyberduck (the system
//! credential store). Only the user's own files and credential store are read.

use aes::cipher::{BlockDecryptMut, BlockEncrypt, KeyInit, KeyIvInit, StreamCipher};
use base64::Engine;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha1::Sha1;
use sha2::{Digest, Sha256, Sha512};
use std::collections::HashMap;

/// A saved password still locked the way the other client stored it.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LockedPassword {
    /// sitemanager.xml `<Pass encoding="crypt" pubkey="…">data</Pass>`.
    Filezilla { pubkey: String, data: String },
    /// WinSCP "Password" value of a session saved with a master password.
    Winscp { value: String },
    /// SecureCRT/SecureFX `"Password"=u…` (before 7.3.3).
    SecurefxV1 { value: String },
    /// SecureCRT/SecureFX `"Password V2"=02:…` or `03:…`.
    SecurefxV2 { value: String },
    /// A Cyberduck bookmark: the password is in the system credential store.
    Cyberduck { protocol: String, host: String, port: Option<u16>, user: Option<String> },
}

#[derive(Debug, Deserialize)]
pub struct UnlockRequest {
    pub key: String,
    pub locked: LockedPassword,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct UnlockResult {
    pub key: String,
    pub password: Option<String>,
    /// "needs_master_password", "wrong_master_password", "not_found" or "unreadable".
    pub error: Option<String>,
}

#[derive(Debug, PartialEq)]
enum Fail {
    NeedsSecret,
    WrongSecret,
    NotFound,
    Unreadable,
}

impl Fail {
    fn code(&self) -> &'static str {
        match self {
            Fail::NeedsSecret => "needs_master_password",
            Fail::WrongSecret => "wrong_master_password",
            Fail::NotFound => "not_found",
            Fail::Unreadable => "unreadable",
        }
    }
}

/// Unlock what can be unlocked. `master_password` is the FileZilla/WinSCP
/// master password or the SecureCRT configuration passphrase, if the user
/// typed one; items that need it and have none come back as
/// "needs_master_password".
#[tauri::command]
pub async fn unlock_imported_passwords(
    items: Vec<UnlockRequest>,
    master_password: Option<String>,
) -> Result<Vec<UnlockResult>, String> {
    tokio::task::spawn_blocking(move || unlock_all(&items, master_password.as_deref().filter(|s| !s.is_empty())))
        .await
        .map_err(|e| e.to_string())
}

fn unlock_all(items: &[UnlockRequest], master: Option<&str>) -> Vec<UnlockResult> {
    // FileZilla derives one key per master password and salt, slowly (100 000
    // rounds): do it once for all sites sharing a key.
    let mut fz_keys: HashMap<String, Option<[u8; 32]>> = HashMap::new();
    items
        .iter()
        .map(|item| {
            let r = match &item.locked {
                LockedPassword::Filezilla { pubkey, data } => match master {
                    None => Err(Fail::NeedsSecret),
                    Some(m) => {
                        let key = fz_keys.entry(pubkey.clone()).or_insert_with(|| filezilla_private_key(pubkey, m));
                        match key {
                            None => Err(Fail::WrongSecret),
                            Some(k) => filezilla_decrypt(pubkey, k, data),
                        }
                    }
                },
                LockedPassword::Winscp { value } => match master {
                    None => Err(Fail::NeedsSecret),
                    Some(m) => winscp_decrypt(value, m),
                },
                LockedPassword::SecurefxV1 { value } => securefx_v1_decrypt(value),
                LockedPassword::SecurefxV2 { value } => {
                    // Most installs have no configuration passphrase: try that first.
                    securefx_v2_decrypt(value, "").or_else(|e| match master {
                        Some(m) => securefx_v2_decrypt(value, m),
                        None if e == Fail::WrongSecret => Err(Fail::NeedsSecret),
                        None => Err(e),
                    })
                }
                LockedPassword::Cyberduck { protocol, host, port, user } => {
                    cyberduck_lookup(protocol, host, *port, user.as_deref()).ok_or(Fail::NotFound)
                }
            };
            match r {
                Ok(password) => UnlockResult { key: item.key.clone(), password: Some(password), error: None },
                Err(e) => UnlockResult { key: item.key.clone(), password: None, error: Some(e.code().to_string()) },
            }
        })
        .collect()
}

// ── FileZilla (libfilezilla encryption.cpp, FileZilla site.cpp) ─────────

const FZ_ITERATIONS: u32 = 100_000;

fn b64(s: &str) -> Option<Vec<u8>> {
    base64::engine::general_purpose::STANDARD
        .decode(s.trim())
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(s.trim()))
        .ok()
}

fn clamp(mut k: [u8; 32]) -> [u8; 32] {
    k[0] &= 248;
    k[31] &= 127;
    k[31] |= 64;
    k
}

/// The private key for `pubkey` (key ‖ salt, base64) from the master
/// password, or None if the password does not produce that public key.
fn filezilla_private_key(pubkey: &str, master: &str) -> Option<[u8; 32]> {
    let pk = b64(pubkey).filter(|p| p.len() == 64)?;
    let mut k = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<Sha256>(master.as_bytes(), &pk[32..], FZ_ITERATIONS, &mut k);
    let k = clamp(k);
    let derived = curve25519_dalek::montgomery::MontgomeryPoint::mul_base_clamped(k);
    (derived.as_bytes() == &pk[..32]).then_some(k)
}

fn fz_derive(eph_salt: &[u8], n: u8, secret: &[u8], eph_key: &[u8], pk: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(eph_salt);
    h.update([n]);
    h.update(secret);
    h.update(eph_key);
    h.update(&pk[..32]);
    h.update(&pk[32..]);
    h.finalize().into()
}

fn filezilla_decrypt(pubkey: &str, private: &[u8; 32], data: &str) -> Result<String, Fail> {
    use aes_gcm::aead::Aead;
    let pk = b64(pubkey).filter(|p| p.len() == 64).ok_or(Fail::Unreadable)?;
    let cipher = b64(data).ok_or(Fail::Unreadable)?;
    if cipher.len() < 64 {
        return Err(Fail::Unreadable);
    }
    let (eph_key, eph_salt) = (&cipher[..32], &cipher[32..64]);
    let mut point = [0u8; 32];
    point.copy_from_slice(eph_key);
    let secret = curve25519_dalek::montgomery::MontgomeryPoint(point).mul_clamped(*private);
    let secret = secret.as_bytes();
    let aes_key = fz_derive(eph_salt, 0, secret, eph_key, &pk);

    // AES-256-GCM (current), else AES-256-CTR (older FileZilla versions).
    let gcm = aes_gcm::Aes256Gcm::new_from_slice(&aes_key).map_err(|_| Fail::Unreadable)?;
    let iv = fz_derive(eph_salt, 2, secret, eph_key, &pk);
    let plain = match gcm.decrypt(aes_gcm::Nonce::from_slice(&iv[..12]), &cipher[64..]) {
        Ok(p) => p,
        Err(_) => {
            let ctr = fz_derive(eph_salt, 1, secret, eph_key, &pk);
            let mut buf = cipher[64..].to_vec();
            let mut c = ctr::Ctr128BE::<aes::Aes256>::new_from_slices(&aes_key, &ctr[..16]).map_err(|_| Fail::Unreadable)?;
            c.apply_keystream(&mut buf);
            buf
        }
    };
    // Passwords are padded with zero bytes to at least 16 bytes.
    if plain.len() < 16 {
        return Err(Fail::Unreadable);
    }
    let end = plain.iter().position(|&b| b == 0).unwrap_or(plain.len());
    if plain[end..].iter().any(|&b| b != 0) {
        return Err(Fail::Unreadable);
    }
    String::from_utf8(plain[..end].to_vec()).map_err(|_| Fail::Unreadable)
}

// ── WinSCP (Security.cpp, Cryptography.cpp, WinConfiguration.cpp) ───────

/// "A35D": the obfuscated flag byte 0xFF followed by "external" (0x01).
const WINSCP_STRONG_PREFIX: &str = "A35D";

#[rustfmt::skip]
const WINSCP_SCRAMBLE: [u8; 256] = [
    0, 223, 235, 233, 240, 185,  88, 102,  22, 130,  27,  53,  79, 125,  66, 201,
   90,  71,  51,  60, 134, 104, 172, 244, 139,  84,  91,  12, 123, 155, 237, 151,
  192,   6,  87,  32, 211,  38, 149,  75, 164, 145,  52, 200, 224, 226, 156,  50,
  136, 190, 232,  63, 129, 209, 181, 120,  28,  99, 168,  94, 198,  40, 238, 112,
   55, 217, 124,  62, 227,  30,  36, 242, 208, 138, 174, 231,  26,  54, 214, 148,
   37, 157,  19, 137, 187, 111, 228,  39, 110,  17, 197, 229, 118, 246, 153,  80,
   21, 128,  69, 117, 234,  35,  58,  67,  92,   7, 132, 189,   5, 103,  10,  15,
  252, 195,  70, 147, 241, 202, 107,  49,  20, 251, 133,  76, 204,  73, 203, 135,
  184,  78, 194, 183,   1, 121, 109,  11, 143, 144, 171, 161,  48, 205, 245,  46,
   31,  72, 169, 131, 239, 160,  25, 207, 218, 146,  43, 140, 127, 255,  81,  98,
   42, 115, 173, 142, 114,  13,   2, 219,  57,  56,  24, 126,   3, 230,  47, 215,
    9,  44, 159,  33, 249,  18,  93,  95,  29, 113, 220,  89,  97, 182, 248,  64,
   68,  34,   4,  82,  74, 196, 213, 165, 179, 250, 108, 254,  59,  14, 236, 175,
   85, 199,  83, 106,  77, 178, 167, 225,  45, 247, 163, 158,   8, 221,  61, 191,
  119,  16, 253, 105, 186,  23, 170, 100, 216,  65, 162, 122, 150, 176, 154, 193,
  206, 222, 188, 152, 210, 243,  96,  41,  86, 180, 101, 177, 166, 141, 212, 116,
];

/// True for a WinSCP password stored with the master password.
pub fn winscp_is_strong(value: &str) -> bool {
    value.len() > WINSCP_STRONG_PREFIX.len() && value[..4].eq_ignore_ascii_case(WINSCP_STRONG_PREFIX)
}

/// WinSCP's AES-256-CTR (little-endian counter in the first 8 bytes,
/// starting at 1) with an HMAC-SHA1 tag, keys from PBKDF2-HMAC-SHA1.
fn winscp_aes(data: &mut [u8], master: &str, salt: &[u8]) -> [u8; 10] {
    let mut kbuf = [0u8; 66];
    pbkdf2::pbkdf2_hmac::<Sha1>(master.as_bytes(), salt, 1000, &mut kbuf);
    let aes = aes::Aes256::new_from_slice(&kbuf[..32]).expect("32-byte key");
    let mut mac = <Hmac<Sha1> as Mac>::new_from_slice(&kbuf[32..64]).expect("any key length");
    mac.update(data); // decrypting: the tag covers the ciphertext
    let mut nonce = [0u8; 16];
    for chunk in data.chunks_mut(16) {
        for b in nonce.iter_mut().take(8) {
            *b = b.wrapping_add(1);
            if *b != 0 {
                break;
            }
        }
        let mut block = aes::Block::clone_from_slice(&nonce);
        aes.encrypt_block(&mut block);
        for (d, k) in chunk.iter_mut().zip(block.iter()) {
            *d ^= k;
        }
    }
    let tag = mac.finalize().into_bytes();
    let mut out = [0u8; 10];
    out.copy_from_slice(&tag[..10]);
    out
}

fn winscp_unscramble(scrambled: &[u8]) -> Option<String> {
    let mut unscramble = [0u8; 256];
    for (i, &v) in WINSCP_SCRAMBLE.iter().enumerate() {
        unscramble[v as usize] = i as u8;
    }
    let mut buf: Vec<u8> = Vec::with_capacity(scrambled.len());
    let mut last: i32 = 31;
    for &c in scrambled {
        if c == 0 {
            break;
        }
        let mut x = unscramble[c as usize] as i32 - 1 - (last % 255);
        if x <= 0 {
            x += 255;
        }
        buf.push(x as u8);
        last = (last + x) % 255 + 1;
    }
    let start = buf.iter().position(|b| b.is_ascii_digit())?;
    let s = &buf[start..];
    if s.len() < 3 || !s[..3].iter().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let len = (s[0] - b'0') as usize + 10 * (s[1] - b'0') as usize + 100 * (s[2] - b'0') as usize;
    let total = ((len + 3) / 17) * 17 + 17;
    if total != buf.len() || total - start - 3 != len {
        return None;
    }
    String::from_utf8(buf[buf.len() - len..].to_vec()).ok()
}

fn winscp_decrypt(value: &str, master: &str) -> Result<String, Fail> {
    if !winscp_is_strong(value) {
        return Err(Fail::Unreadable);
    }
    let blob = hex::decode(&value[4..]).map_err(|_| Fail::Unreadable)?;
    if blob.len() <= 26 {
        return Err(Fail::Unreadable);
    }
    let (salt, rest) = blob.split_at(16);
    let (cipher, mac) = rest.split_at(rest.len() - 10);
    let mut plain = cipher.to_vec();
    if winscp_aes(&mut plain, master, salt) != mac {
        return Err(Fail::WrongSecret);
    }
    winscp_unscramble(&plain).ok_or(Fail::Unreadable)
}

// ── SecureCRT / SecureFX ────────────────────────────────────────────────

const SCRT_V1_KEY1: [u8; 16] = [0x24, 0xA6, 0x3D, 0xDE, 0x5B, 0xD3, 0xB3, 0x82, 0x9C, 0x7E, 0x06, 0xF4, 0x08, 0x16, 0xAA, 0x07];
const SCRT_V1_KEY2: [u8; 16] = [0x5F, 0xB0, 0x45, 0xA2, 0x94, 0x17, 0xD9, 0x16, 0xC6, 0xC6, 0xA2, 0xFF, 0x06, 0x41, 0x82, 0xB7];

fn blowfish_cbc_decrypt(key: &[u8], data: &mut [u8]) -> Option<()> {
    if data.len() % 8 != 0 {
        return None;
    }
    let mut d = cbc::Decryptor::<blowfish::Blowfish>::new_from_slices(key, &[0u8; 8]).ok()?;
    for block in data.chunks_mut(8) {
        d.decrypt_block_mut(blowfish::cipher::generic_array::GenericArray::from_mut_slice(block));
    }
    Some(())
}

fn securefx_v1_decrypt(value: &str) -> Result<String, Fail> {
    let hex_part = value.trim().trim_start_matches(['u', 'U']);
    let mut data = hex::decode(hex_part).map_err(|_| Fail::Unreadable)?;
    if data.len() <= 8 {
        return Err(Fail::Unreadable);
    }
    blowfish_cbc_decrypt(&SCRT_V1_KEY1, &mut data).ok_or(Fail::Unreadable)?;
    let mut inner = data[4..data.len() - 4].to_vec();
    blowfish_cbc_decrypt(&SCRT_V1_KEY2, &mut inner).ok_or(Fail::Unreadable)?;
    let term = (0..inner.len().saturating_sub(1))
        .step_by(2)
        .find(|&i| inner[i] == 0 && inner[i + 1] == 0)
        .ok_or(Fail::Unreadable)?;
    if inner.len() - (term + 2) != 8 - (term + 2) % 8 {
        return Err(Fail::Unreadable);
    }
    let units: Vec<u16> = inner[..term].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    String::from_utf16(&units).map_err(|_| Fail::Unreadable)
}

/// bcrypt_pbkdf as in OpenSSH, but accepting an empty passphrase (SecureCRT's
/// default "no configuration passphrase").
fn bcrypt_pbkdf(pass: &[u8], salt: &[u8], rounds: u32, out_len: usize) -> Vec<u8> {
    fn bhash(sha_pass: &[u8], sha_salt: &[u8]) -> [u8; 32] {
        let mut bf = blowfish::Blowfish::bc_init_state();
        bf.salted_expand_key(sha_salt, sha_pass);
        for _ in 0..64 {
            bf.bc_expand_key(sha_salt);
            bf.bc_expand_key(sha_pass);
        }
        let seed = b"OxychromaticBlowfishSwatDynamite";
        let mut cdata = [0u32; 8];
        for (i, w) in cdata.iter_mut().enumerate() {
            *w = u32::from_be_bytes(seed[i * 4..i * 4 + 4].try_into().unwrap());
        }
        for _ in 0..64 {
            for i in (0..8).step_by(2) {
                let [l, r] = bf.bc_encrypt([cdata[i], cdata[i + 1]]);
                cdata[i] = l;
                cdata[i + 1] = r;
            }
        }
        let mut out = [0u8; 32];
        for (i, w) in cdata.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&w.to_le_bytes());
        }
        out
    }
    let stride = out_len.div_ceil(32);
    let sha_pass = Sha512::digest(pass);
    let mut mem = vec![0u8; stride * 32];
    for block in 0..stride {
        let mut h = Sha512::new();
        h.update(salt);
        h.update(((block + 1) as u32).to_be_bytes());
        let mut t = bhash(&sha_pass, &h.finalize());
        let mut acc = t;
        for _ in 1..rounds {
            t = bhash(&sha_pass, &Sha512::digest(t));
            for (a, b) in acc.iter_mut().zip(t.iter()) {
                *a ^= b;
            }
        }
        mem[block * 32..block * 32 + 32].copy_from_slice(&acc);
    }
    (0..out_len).map(|i| mem[(i % stride) * 32 + i / stride]).collect()
}

fn securefx_v2_decrypt(value: &str, passphrase: &str) -> Result<String, Fail> {
    let value = value.trim();
    let (prefix, hex_part) = value.split_once(':').ok_or(Fail::Unreadable)?;
    let data = hex::decode(hex_part).map_err(|_| Fail::Unreadable)?;
    let (key, iv, mut cipher): ([u8; 32], [u8; 16], Vec<u8>) = match prefix {
        "02" => (Sha256::digest(passphrase.as_bytes()).into(), [0u8; 16], data),
        "03" => {
            if data.len() < 16 {
                return Err(Fail::Unreadable);
            }
            let kdf = bcrypt_pbkdf(passphrase.as_bytes(), &data[..16], 16, 48);
            (kdf[..32].try_into().unwrap(), kdf[32..48].try_into().unwrap(), data[16..].to_vec())
        }
        _ => return Err(Fail::Unreadable),
    };
    if cipher.is_empty() || cipher.len() % 16 != 0 {
        return Err(Fail::Unreadable);
    }
    let mut d = cbc::Decryptor::<aes::Aes256>::new_from_slices(&key, &iv).map_err(|_| Fail::Unreadable)?;
    for block in cipher.chunks_mut(16) {
        d.decrypt_block_mut(aes::Block::from_mut_slice(block));
    }
    // len (u32 LE) ‖ text ‖ SHA-256(text) ‖ padding. A wrong passphrase
    // fails these checks.
    let len = u32::from_le_bytes(cipher[..4].try_into().unwrap()) as usize;
    if cipher.len() < 4 + len + 32 {
        return Err(Fail::WrongSecret);
    }
    let text = &cipher[4..4 + len];
    let mut pad = 16 - (4 + len + 32) % 16;
    if pad < 8 {
        pad += 16;
    }
    if cipher.len() != 4 + len + 32 + pad || Sha256::digest(text).as_slice() != &cipher[4 + len..4 + len + 32] {
        return Err(Fail::WrongSecret);
    }
    String::from_utf8(text.to_vec()).map_err(|_| Fail::Unreadable)
}

// ── Cyberduck ───────────────────────────────────────────────────────────

/// Whether a credential target written by Cyberduck belongs to this bookmark.
/// Current versions write "cyberduck:<protocol>:<host>[:<port>][?user=<user>]",
/// older ones "<scheme>://<user>@<host>[:<port>]".
fn cyberduck_target_matches(target: &str, cred_user: &str, protocol: &str, host: &str, user: Option<&str>) -> Option<u8> {
    let t = target.to_ascii_lowercase();
    let host = host.to_ascii_lowercase();
    let user_ok = |u: &str| {
        u.is_empty()
            || cred_user.eq_ignore_ascii_case(u)
            || t.contains(&format!("user={}", u.to_ascii_lowercase()))
            || t.contains(&format!("{}@", u.to_ascii_lowercase()))
    };
    if !user_ok(user.unwrap_or("")) {
        return None;
    }
    let host_at = |s: &str| {
        s.match_indices(&host).any(|(i, _)| {
            let before = s[..i].chars().last();
            let after = s[i + host.len()..].chars().next();
            matches!(before, Some(':') | Some('@') | Some('/')) && matches!(after, None | Some(':') | Some('?') | Some('/'))
        })
    };
    if t.starts_with("cyberduck:") && host_at(&t) {
        let exact = t.starts_with(&format!("cyberduck:{}:", protocol.to_ascii_lowercase()));
        return Some(if exact { 3 } else { 2 });
    }
    if t.contains("://") && host_at(&t) {
        return Some(1);
    }
    None
}

#[cfg(windows)]
fn cyberduck_lookup(protocol: &str, host: &str, _port: Option<u16>, user: Option<&str>) -> Option<String> {
    use windows_sys::Win32::Security::Credentials::{CredEnumerateW, CredFree, CREDENTIALW};
    unsafe fn wide(p: *const u16) -> String {
        if p.is_null() {
            return String::new();
        }
        let mut n = 0;
        while *p.add(n) != 0 {
            n += 1;
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(p, n))
    }
    let mut count: u32 = 0;
    let mut creds: *mut *mut CREDENTIALW = std::ptr::null_mut();
    // SAFETY: CredEnumerateW fills `creds` with `count` pointers, freed by CredFree below.
    let ok = unsafe { CredEnumerateW(std::ptr::null(), 0, &mut count, &mut creds) };
    if ok == 0 || creds.is_null() {
        return None;
    }
    let mut best: Option<(u8, String)> = None;
    for i in 0..count as usize {
        // SAFETY: i < count, each entry is a valid CREDENTIALW.
        let c = unsafe { &**creds.add(i) };
        let target = unsafe { wide(c.TargetName) };
        let cred_user = unsafe { wide(c.UserName) };
        let Some(score) = cyberduck_target_matches(&target, &cred_user, protocol, host, user) else { continue };
        if best.as_ref().is_some_and(|(s, _)| *s >= score) || c.CredentialBlob.is_null() || c.CredentialBlobSize == 0 {
            continue;
        }
        let blob = unsafe { std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize) };
        let text = if blob.len() % 2 == 0 {
            let units: Vec<u16> = blob.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect();
            String::from_utf16(&units).ok()
        } else {
            None
        }
        .or_else(|| String::from_utf8(blob.to_vec()).ok());
        if let Some(text) = text.filter(|t| !t.is_empty()) {
            best = Some((score, text));
        }
    }
    unsafe { CredFree(creds as *const _) };
    best.map(|(_, p)| p)
}

#[cfg(target_os = "macos")]
fn cyberduck_lookup(_protocol: &str, host: &str, _port: Option<u16>, user: Option<&str>) -> Option<String> {
    // Cyberduck keeps internet passwords in the login keychain; macOS asks
    // the user before handing one over.
    let mut cmd = std::process::Command::new("/usr/bin/security");
    cmd.args(["find-internet-password", "-s", host, "-w"]);
    if let Some(u) = user.filter(|u| !u.is_empty()) {
        cmd.args(["-a", u]);
    }
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let pw = String::from_utf8(out.stdout).ok()?;
    let pw = pw.strip_suffix('\n').unwrap_or(&pw).to_string();
    (!pw.is_empty()).then_some(pw)
}

#[cfg(not(any(windows, target_os = "macos")))]
fn cyberduck_lookup(_protocol: &str, _host: &str, _port: Option<u16>, _user: Option<&str>) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use aes::cipher::BlockEncryptMut;

    // Encryption written from the same sources, to check the round trip.

    fn fz_encrypt(pubkey: &str, plain: &str, gcm: bool) -> String {
        use aes_gcm::aead::Aead;
        let pk = b64(pubkey).unwrap();
        let eph_priv = clamp([7u8; 32]);
        let eph_key = curve25519_dalek::montgomery::MontgomeryPoint::mul_base_clamped(eph_priv);
        let eph_salt = [9u8; 32];
        let mut point = [0u8; 32];
        point.copy_from_slice(&pk[..32]);
        let secret = curve25519_dalek::montgomery::MontgomeryPoint(point).mul_clamped(eph_priv);
        let aes_key = fz_derive(&eph_salt, 0, secret.as_bytes(), eph_key.as_bytes(), &pk);
        let mut padded = plain.as_bytes().to_vec();
        while padded.len() < 16 {
            padded.push(0);
        }
        let body = if gcm {
            let iv = fz_derive(&eph_salt, 2, secret.as_bytes(), eph_key.as_bytes(), &pk);
            aes_gcm::Aes256Gcm::new_from_slice(&aes_key)
                .unwrap()
                .encrypt(aes_gcm::Nonce::from_slice(&iv[..12]), padded.as_slice())
                .unwrap()
        } else {
            let ctr = fz_derive(&eph_salt, 1, secret.as_bytes(), eph_key.as_bytes(), &pk);
            let mut c = ctr::Ctr128BE::<aes::Aes256>::new_from_slices(&aes_key, &ctr[..16]).unwrap();
            c.apply_keystream(&mut padded);
            padded
        };
        let mut out = eph_key.as_bytes().to_vec();
        out.extend_from_slice(&eph_salt);
        out.extend_from_slice(&body);
        base64::engine::general_purpose::STANDARD.encode(out)
    }

    fn fz_pubkey(master: &str) -> String {
        let salt = [3u8; 32];
        let mut k = [0u8; 32];
        pbkdf2::pbkdf2_hmac::<Sha256>(master.as_bytes(), &salt, FZ_ITERATIONS, &mut k);
        let p = curve25519_dalek::montgomery::MontgomeryPoint::mul_base_clamped(clamp(k));
        let mut raw = p.as_bytes().to_vec();
        raw.extend_from_slice(&salt);
        base64::engine::general_purpose::STANDARD.encode(raw)
    }

    #[test]
    fn filezilla_round_trip() {
        let pubkey = fz_pubkey("correct horse");
        let items = vec![
            UnlockRequest {
                key: "a".into(),
                locked: LockedPassword::Filezilla { pubkey: pubkey.clone(), data: fz_encrypt(&pubkey, "s3cr3t-ünï", true) },
            },
            UnlockRequest {
                key: "b".into(),
                locked: LockedPassword::Filezilla { pubkey: pubkey.clone(), data: fz_encrypt(&pubkey, "a-much-longer-password-1234", false) },
            },
        ];
        let ok = unlock_all(&items, Some("correct horse"));
        assert_eq!(ok[0].password.as_deref(), Some("s3cr3t-ünï"));
        assert_eq!(ok[1].password.as_deref(), Some("a-much-longer-password-1234"));
        let wrong = unlock_all(&items, Some("wrong"));
        assert_eq!(wrong[0].error.as_deref(), Some("wrong_master_password"));
        let none = unlock_all(&items, None);
        assert_eq!(none[0].error.as_deref(), Some("needs_master_password"));
    }

    fn winscp_scramble(password: &str, filler: u8) -> Vec<u8> {
        let len = password.len();
        let padding = ((len + 3) / 17) * 17 + 17 - 3 - len;
        let mut buf = vec![filler; padding];
        buf.extend_from_slice(format!("{}{}{}", len % 10, (len / 10) % 10, (len / 100) % 10).as_bytes());
        buf.extend_from_slice(password.as_bytes());
        let mut last: usize = 31;
        for b in buf.iter_mut() {
            last = (last + *b as usize) % 255 + 1;
            *b = WINSCP_SCRAMBLE[last];
        }
        buf
    }

    fn winscp_encrypt(password: &str, master: &str) -> String {
        let salt = [5u8; 16];
        let mut data = winscp_scramble(password, b'x');
        // Encrypt: CTR is symmetric; the tag is over the ciphertext.
        let mut kbuf = [0u8; 66];
        pbkdf2::pbkdf2_hmac::<Sha1>(master.as_bytes(), &salt, 1000, &mut kbuf);
        let aes = aes::Aes256::new_from_slice(&kbuf[..32]).unwrap();
        let mut nonce = [0u8; 16];
        for chunk in data.chunks_mut(16) {
            for b in nonce.iter_mut().take(8) {
                *b = b.wrapping_add(1);
                if *b != 0 {
                    break;
                }
            }
            let mut block = aes::Block::clone_from_slice(&nonce);
            aes.encrypt_block(&mut block);
            for (d, k) in chunk.iter_mut().zip(block.iter()) {
                *d ^= k;
            }
        }
        let mut mac = <Hmac<Sha1> as Mac>::new_from_slice(&kbuf[32..64]).unwrap();
        mac.update(&data);
        let tag = mac.finalize().into_bytes();
        let mut blob = salt.to_vec();
        blob.extend_from_slice(&data);
        blob.extend_from_slice(&tag[..10]);
        format!("{}{}", WINSCP_STRONG_PREFIX, hex::encode_upper(blob))
    }

    #[test]
    fn winscp_round_trip() {
        let value = winscp_encrypt("pa55-wörd", "master!");
        assert!(winscp_is_strong(&value));
        assert_eq!(winscp_decrypt(&value, "master!"), Ok("pa55-wörd".to_string()));
        assert_eq!(winscp_decrypt(&value, "nope"), Err(Fail::WrongSecret));
        let long = "x".repeat(40);
        assert_eq!(winscp_decrypt(&winscp_encrypt(&long, "m"), "m"), Ok(long));
    }

    fn blowfish_cbc_encrypt(key: &[u8], data: &mut [u8]) {
        let mut e = cbc::Encryptor::<blowfish::Blowfish>::new_from_slices(key, &[0u8; 8]).unwrap();
        for block in data.chunks_mut(8) {
            e.encrypt_block_mut(blowfish::cipher::generic_array::GenericArray::from_mut_slice(block));
        }
    }

    #[test]
    fn securefx_v1_round_trip() {
        let pw = "hunter2-ü";
        let mut plain: Vec<u8> = pw.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        plain.extend_from_slice(&[0, 0]);
        let pad = 8 - plain.len() % 8;
        plain.extend(std::iter::repeat(0xAB).take(pad));
        blowfish_cbc_encrypt(&SCRT_V1_KEY2, &mut plain);
        let mut outer = vec![1, 2, 3, 4];
        outer.extend_from_slice(&plain);
        outer.extend_from_slice(&[5, 6, 7, 8]);
        blowfish_cbc_encrypt(&SCRT_V1_KEY1, &mut outer);
        assert_eq!(securefx_v1_decrypt(&format!("u{}", hex::encode(outer))), Ok(pw.to_string()));
    }

    fn securefx_v2_encrypt(pw: &str, passphrase: &str, prefix: &str) -> String {
        let text = pw.as_bytes();
        let mut plain = (text.len() as u32).to_le_bytes().to_vec();
        plain.extend_from_slice(text);
        plain.extend_from_slice(&Sha256::digest(text));
        let mut pad = 16 - plain.len() % 16;
        if pad < 8 {
            pad += 16;
        }
        plain.extend(std::iter::repeat(0x5A).take(pad));
        let salt = [0x11u8; 16];
        let (key, iv): ([u8; 32], [u8; 16]) = if prefix == "02" {
            (Sha256::digest(passphrase.as_bytes()).into(), [0; 16])
        } else {
            let kdf = bcrypt_pbkdf(passphrase.as_bytes(), &salt, 16, 48);
            (kdf[..32].try_into().unwrap(), kdf[32..].try_into().unwrap())
        };
        let mut e = cbc::Encryptor::<aes::Aes256>::new_from_slices(&key, &iv).unwrap();
        for block in plain.chunks_mut(16) {
            e.encrypt_block_mut(aes::Block::from_mut_slice(block));
        }
        let mut out = if prefix == "03" { salt.to_vec() } else { Vec::new() };
        out.extend_from_slice(&plain);
        format!("{}:{}", prefix, hex::encode(out))
    }

    #[test]
    fn securefx_v2_round_trip() {
        for prefix in ["02", "03"] {
            let v = securefx_v2_encrypt("Pässword 1", "", prefix);
            assert_eq!(securefx_v2_decrypt(&v, ""), Ok("Pässword 1".to_string()), "{}", prefix);
            let v = securefx_v2_encrypt("other", "my passphrase", prefix);
            assert_eq!(securefx_v2_decrypt(&v, "my passphrase"), Ok("other".to_string()));
            let items = vec![UnlockRequest { key: "k".into(), locked: LockedPassword::SecurefxV2 { value: v } }];
            assert_eq!(unlock_all(&items, None)[0].error.as_deref(), Some("needs_master_password"));
            assert_eq!(unlock_all(&items, Some("my passphrase"))[0].password.as_deref(), Some("other"));
        }
    }

    #[test]
    fn own_bcrypt_pbkdf_matches_openssh() {
        // Known answer from the bcrypt_pbkdf test suite (OpenBSD regress).
        let out = bcrypt_pbkdf(b"password", b"salt", 4, 32);
        assert_eq!(
            hex::encode(out),
            "5bbf0cc293587f1c3635555c27796598d47e579071bf427e9d8fbe842aba34d9"
        );
    }

    #[test]
    fn own_bcrypt_pbkdf_matches_crate() {
        let mut expected = [0u8; 48];
        ::bcrypt_pbkdf::bcrypt_pbkdf("my passphrase", &[0x11u8; 16], 16, &mut expected).unwrap();
        assert_eq!(bcrypt_pbkdf(b"my passphrase", &[0x11u8; 16], 16, 48), expected.to_vec());
    }

    #[test]
    fn cyberduck_targets() {
        let m = |t: &str, cu: &str, u: Option<&str>| cyberduck_target_matches(t, cu, "sftp", "example.com", u);
        assert_eq!(m("cyberduck:sftp:example.com?user=bob", "", Some("bob")), Some(3));
        assert_eq!(m("Cyberduck:ftp:example.com:2121?user=bob", "bob", Some("bob")), Some(2));
        assert_eq!(m("sftp://bob@example.com", "bob", Some("bob")), Some(1));
        assert_eq!(m("cyberduck:sftp:example.com?user=alice", "alice", Some("bob")), None);
        assert_eq!(m("cyberduck:sftp:notexample.com?user=bob", "bob", Some("bob")), None);
        assert_eq!(m("git:https://github.com", "bob", Some("bob")), None);
    }
}
