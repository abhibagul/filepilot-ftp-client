//! Private key files in the formats people have:
//! - OpenSSH (`-----BEGIN OPENSSH PRIVATE KEY-----`), with or without a passphrase;
//! - PEM: PKCS#1 RSA (`BEGIN RSA PRIVATE KEY`, e.g. AWS `.pem`), PKCS#8
//!   (`BEGIN PRIVATE KEY`, `BEGIN ENCRYPTED PRIVATE KEY`), and the old
//!   passphrase-protected PKCS#1 (`Proc-Type: 4,ENCRYPTED`, AES-128-CBC);
//! - PuTTY `.ppk`, versions 2 and 3 (RSA, Ed25519, ECDSA), plain or
//!   protected with a passphrase (AES-256-CBC; version 3 derives its key with
//!   Argon2).

use ssh_key::private::{EcdsaKeypair, EcdsaPrivateKey, Ed25519Keypair, Ed25519PrivateKey, KeypairData, RsaKeypair, RsaPrivateKey};
use ssh_key::public::{EcdsaPublicKey, KeyData};
use ssh_key::{Mpint, PrivateKey, PublicKey};

/// The key needs a passphrase and none was given.
pub const NEEDS_PASSPHRASE: &str = "This private key is protected with a passphrase: enter it in the connection's settings";
/// The passphrase given does not open the key.
pub const WRONG_PASSPHRASE: &str = "The passphrase for this private key is not right";

/// Read a private key file's text, opening it with `passphrase` if it is protected.
pub fn parse_private_key(text: &str, passphrase: Option<&str>) -> Result<PrivateKey, String> {
    let text = text.trim_start_matches('\u{feff}').trim();
    let passphrase = passphrase.filter(|p| !p.is_empty());
    if text.starts_with("PuTTY-User-Key-File-") {
        return ppk::decode(text, passphrase);
    }
    if text.contains("BEGIN EC PRIVATE KEY") {
        return Err("This EC key is in the old PEM format, which is not supported: convert it with `ssh-keygen -p -f <file>` (it rewrites it in the OpenSSH format)".into());
    }
    if text.contains("BEGIN DSA PRIVATE KEY") {
        return Err("DSA keys are no longer accepted by SSH servers: make an Ed25519 or RSA key instead".into());
    }
    if !text.contains("-----BEGIN ") {
        return Err("This does not look like a private key file (expected an OpenSSH, PEM or PuTTY .ppk key)".into());
    }
    let encrypted = text.contains("ENCRYPTED") || is_encrypted_openssh(text);
    if encrypted && passphrase.is_none() {
        return Err(NEEDS_PASSPHRASE.into());
    }
    match russh::keys::decode_secret_key(text, passphrase) {
        Ok(key) => Ok(key),
        Err(e) => Err(match e {
            russh::keys::Error::KeyIsEncrypted => NEEDS_PASSPHRASE.into(),
            _ if encrypted => {
                let msg = e.to_string();
                if text.contains("DEK-Info") && !text.contains("AES-128-CBC") {
                    "This PEM key is protected with a cipher that is not supported (only AES-128-CBC): convert it with `ssh-keygen -p -f <file>`".into()
                } else if msg.to_lowercase().contains("unsupported") {
                    format!("Could not read the key: {}", msg)
                } else {
                    WRONG_PASSPHRASE.into()
                }
            }
            _ => format!("Could not read the key: {}", e),
        }),
    }
}

/// An OpenSSH-format key protected with a passphrase (its cipher is not "none").
fn is_encrypted_openssh(text: &str) -> bool {
    if !text.contains("BEGIN OPENSSH PRIVATE KEY") {
        return false;
    }
    PrivateKey::from_openssh(text).map(|k| k.is_encrypted()).unwrap_or(false)
}

/// The public key, in the `authorized_keys` format, of a private key file (to show or copy).
pub fn public_key_line(text: &str, passphrase: Option<&str>) -> Result<String, String> {
    let key = parse_private_key(text, passphrase)?;
    key.public_key().to_openssh().map_err(|e| e.to_string())
}

/// The kind of key file a text is, as other programs read them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyFormat {
    /// PuTTY's .ppk.
    Ppk,
    /// OpenSSH or PEM: what `ssh` (and so VS Code) reads.
    OpenSsh,
}

/// What kind of key file `text` is (None: not a key file).
pub fn key_format(text: &str) -> Option<KeyFormat> {
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.starts_with("PuTTY-User-Key-File-") {
        Some(KeyFormat::Ppk)
    } else if text.contains("-----BEGIN ") && text.contains("PRIVATE KEY") {
        Some(KeyFormat::OpenSsh)
    } else {
        None
    }
}

/// The key file is protected with a passphrase.
pub fn is_protected(text: &str) -> bool {
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.starts_with("PuTTY-User-Key-File-") {
        return text.lines().any(|l| l.trim_end().starts_with("Encryption: ") && l.trim_end() != "Encryption: none");
    }
    text.contains("ENCRYPTED") || is_encrypted_openssh(text)
}

/// The key in OpenSSH's format, without a passphrase (for `ssh -i`).
pub fn to_openssh(key: &PrivateKey) -> Result<String, String> {
    key.to_openssh(ssh_key::LineEnding::LF).map(|s| s.to_string()).map_err(|e| format!("Could not write the key: {}", e))
}

/// The key as a PuTTY .ppk file (version 3), without a passphrase (for `putty -i`).
pub fn to_ppk(key: &PrivateKey) -> Result<String, String> {
    ppk::encode(key)
}

mod ppk {
    use super::*;
    use aes::cipher::{BlockDecryptMut, KeyIvInit};
    use hmac::{Hmac, Mac};
    use sha1::Sha1;
    use sha2::{Digest, Sha256};
    use ssh_encoding::{Decode, Reader};

    struct Fields<'a> {
        version: u8,
        algorithm: &'a str,
        encryption: &'a str,
        comment: &'a str,
        public: Vec<u8>,
        private: Vec<u8>,
        mac: Vec<u8>,
        kdf: Option<(&'a str, u32, u32, u32, Vec<u8>)>,
    }

    fn b64(lines: &[&str]) -> Result<Vec<u8>, String> {
        use base64::Engine;
        base64::engine::general_purpose::STANDARD
            .decode(lines.concat())
            .map_err(|_| "The .ppk file is damaged (its key data is not valid)".to_string())
    }

    fn read(text: &str) -> Result<Fields<'_>, String> {
        let lines: Vec<&str> = text.lines().map(|l| l.trim_end_matches('\r')).collect();
        let damaged = || "The .ppk file is damaged or incomplete".to_string();
        let mut f = Fields { version: 0, algorithm: "", encryption: "none", comment: "", public: vec![], private: vec![], mac: vec![], kdf: None };
        let (mut kdf_name, mut mem, mut passes, mut par, mut salt) = (None, 0u32, 0u32, 0u32, vec![]);
        let mut i = 0;
        while i < lines.len() {
            let Some((key, value)) = lines[i].split_once(": ") else {
                i += 1;
                continue;
            };
            let value = value.trim();
            let block = |n: &str, i: usize| -> Result<(Vec<u8>, usize), String> {
                let n: usize = n.parse().map_err(|_| damaged())?;
                let end = i + 1 + n;
                if end > lines.len() {
                    return Err(damaged());
                }
                Ok((b64(&lines[i + 1..end])?, end))
            };
            match key {
                "PuTTY-User-Key-File-2" => (f.version, f.algorithm) = (2, value),
                "PuTTY-User-Key-File-3" => (f.version, f.algorithm) = (3, value),
                "Encryption" => f.encryption = value,
                "Comment" => f.comment = value,
                "Key-Derivation" => kdf_name = Some(value),
                "Argon2-Memory" => mem = value.parse().map_err(|_| damaged())?,
                "Argon2-Passes" => passes = value.parse().map_err(|_| damaged())?,
                "Argon2-Parallelism" => par = value.parse().map_err(|_| damaged())?,
                "Argon2-Salt" => salt = hex::decode(value).map_err(|_| damaged())?,
                "Private-MAC" => f.mac = hex::decode(value).map_err(|_| damaged())?,
                "Public-Lines" => {
                    let (data, end) = block(value, i)?;
                    f.public = data;
                    i = end;
                    continue;
                }
                "Private-Lines" => {
                    let (data, end) = block(value, i)?;
                    f.private = data;
                    i = end;
                    continue;
                }
                _ => {}
            }
            i += 1;
        }
        if f.version == 0 {
            return Err("Only PuTTY key files of version 2 and 3 can be read: save the key again with a recent PuTTYgen".into());
        }
        if f.public.is_empty() || f.private.is_empty() || f.mac.is_empty() {
            return Err(damaged());
        }
        if let Some(name) = kdf_name {
            f.kdf = Some((name, mem, passes, par, salt));
        }
        Ok(f)
    }

    fn ssh_string(out: &mut Vec<u8>, data: &[u8]) {
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        out.extend_from_slice(data);
    }

    fn lines64(data: &[u8]) -> Vec<String> {
        use base64::Engine;
        let text = base64::engine::general_purpose::STANDARD.encode(data);
        text.as_bytes().chunks(64).map(|c| String::from_utf8_lossy(c).to_string()).collect()
    }

    /// Version 3, "Encryption: none": its MAC key is empty.
    pub(super) fn encode(key: &PrivateKey) -> Result<String, String> {
        use ssh_encoding::Encode;
        let bad = |e: ssh_encoding::Error| format!("Could not write the key: {}", e);
        let algorithm = key.algorithm().as_str().to_string();
        let public = key.public_key().to_bytes().map_err(|e| format!("Could not write the key: {}", e))?;
        let mut private: Vec<u8> = Vec::new();
        match key.key_data() {
            KeypairData::Rsa(k) => {
                k.private.d.encode(&mut private).map_err(bad)?;
                k.private.p.encode(&mut private).map_err(bad)?;
                k.private.q.encode(&mut private).map_err(bad)?;
                k.private.iqmp.encode(&mut private).map_err(bad)?;
            }
            KeypairData::Ed25519(k) => {
                k.private.to_bytes().as_slice().encode(&mut private).map_err(bad)?;
            }
            KeypairData::Ecdsa(k) => {
                let d = Mpint::from_positive_bytes(k.private_key_bytes()).map_err(|e| format!("Could not write the key: {}", e))?;
                d.encode(&mut private).map_err(bad)?;
            }
            _ => return Err(format!("This kind of key ({}) cannot be saved for PuTTY: use RSA, Ed25519 or ECDSA", algorithm)),
        }
        let comment = key.comment().replace(['\r', '\n'], " ");
        let mut data = Vec::new();
        ssh_string(&mut data, algorithm.as_bytes());
        ssh_string(&mut data, b"none");
        ssh_string(&mut data, comment.as_bytes());
        ssh_string(&mut data, &public);
        ssh_string(&mut data, &private);
        let mut m = <Hmac<Sha256> as Mac>::new_from_slice(&[]).map_err(|e| e.to_string())?;
        m.update(&data);
        let mac = hex::encode(m.finalize().into_bytes());
        let (pubs, privs) = (lines64(&public), lines64(&private));
        let mut out = format!("PuTTY-User-Key-File-3: {}\nEncryption: none\nComment: {}\nPublic-Lines: {}\n", algorithm, comment, pubs.len());
        for l in pubs {
            out.push_str(&l);
            out.push('\n');
        }
        out.push_str(&format!("Private-Lines: {}\n", privs.len()));
        for l in privs {
            out.push_str(&l);
            out.push('\n');
        }
        out.push_str(&format!("Private-MAC: {}\n", mac));
        Ok(out)
    }

    pub(super) fn decode(text: &str, passphrase: Option<&str>) -> Result<PrivateKey, String> {
        let mut f = read(text)?;
        let encrypted = match f.encryption {
            "none" => false,
            "aes256-cbc" => true,
            other => return Err(format!("This .ppk key uses an unknown protection ({})", other)),
        };
        let pass = if encrypted { passphrase.ok_or(NEEDS_PASSPHRASE)? } else { "" };

        // The cipher key and IV, and the MAC key.
        let (cipher_key, iv, mac_key): ([u8; 32], [u8; 16], Vec<u8>) = if f.version == 2 {
            let mut key = [0u8; 32];
            if encrypted {
                let mut k = Sha1::new();
                k.update([0, 0, 0, 0]);
                k.update(pass.as_bytes());
                let a = k.finalize();
                let mut k = Sha1::new();
                k.update([0, 0, 0, 1]);
                k.update(pass.as_bytes());
                let b = k.finalize();
                key[..20].copy_from_slice(&a);
                key[20..].copy_from_slice(&b[..12]);
            }
            let mut m = Sha1::new();
            m.update(b"putty-private-key-file-mac-key");
            m.update(pass.as_bytes());
            (key, [0u8; 16], m.finalize().to_vec())
        } else if encrypted {
            let (name, mem, passes, par, salt) = f.kdf.take().ok_or("The .ppk file is damaged (no key derivation)")?;
            let algorithm = match name {
                "Argon2id" => argon2::Algorithm::Argon2id,
                "Argon2i" => argon2::Algorithm::Argon2i,
                "Argon2d" => argon2::Algorithm::Argon2d,
                other => return Err(format!("This .ppk key uses an unknown key derivation ({})", other)),
            };
            let params = argon2::Params::new(mem, passes, par, Some(80)).map_err(|e| format!("The .ppk key's settings are not valid: {}", e))?;
            let mut out = [0u8; 80];
            argon2::Argon2::new(algorithm, argon2::Version::V0x13, params)
                .hash_password_into(pass.as_bytes(), &salt, &mut out)
                .map_err(|e| format!("Could not open the .ppk key: {}", e))?;
            let mut key = [0u8; 32];
            let mut iv = [0u8; 16];
            key.copy_from_slice(&out[..32]);
            iv.copy_from_slice(&out[32..48]);
            (key, iv, out[48..80].to_vec())
        } else {
            ([0u8; 32], [0u8; 16], Vec::new())
        };

        if encrypted {
            if f.private.len() % 16 != 0 {
                return Err("The .ppk file is damaged (its private part has a wrong length)".into());
            }
            cbc::Decryptor::<aes::Aes256>::new(&cipher_key.into(), &iv.into())
                .decrypt_padded_mut::<aes::cipher::block_padding::NoPadding>(&mut f.private)
                .map_err(|_| "The .ppk file is damaged".to_string())?;
        }

        // The MAC covers the algorithm, protection, comment and both parts: a
        // wrong passphrase (or a changed file) does not match.
        let mut data = Vec::new();
        ssh_string(&mut data, f.algorithm.as_bytes());
        ssh_string(&mut data, f.encryption.as_bytes());
        ssh_string(&mut data, f.comment.as_bytes());
        ssh_string(&mut data, &f.public);
        ssh_string(&mut data, &f.private);
        let ok = if f.version == 2 {
            let mut m = <Hmac<Sha1> as Mac>::new_from_slice(&mac_key).map_err(|e| e.to_string())?;
            m.update(&data);
            m.verify_slice(&f.mac).is_ok()
        } else {
            let mut m = <Hmac<Sha256> as Mac>::new_from_slice(&mac_key).map_err(|e| e.to_string())?;
            m.update(&data);
            m.verify_slice(&f.mac).is_ok()
        };
        if !ok {
            return Err(if encrypted { WRONG_PASSPHRASE.into() } else { "The .ppk file is damaged (its check does not match)".into() });
        }

        let public = PublicKey::from_bytes(&f.public).map_err(|e| format!("Could not read the .ppk public key: {}", e))?;
        let mut r: &[u8] = &f.private;
        fn bad(e: impl std::fmt::Display) -> String {
            format!("Could not read the .ppk private key: {}", e)
        }
        let keypair = match public.key_data() {
            KeyData::Rsa(pk) => {
                let d = Mpint::decode(&mut r).map_err(bad)?;
                let p = Mpint::decode(&mut r).map_err(bad)?;
                let q = Mpint::decode(&mut r).map_err(bad)?;
                let iqmp = Mpint::decode(&mut r).map_err(bad)?;
                KeypairData::Rsa(RsaKeypair { public: pk.clone(), private: RsaPrivateKey { d, iqmp, p, q } })
            }
            KeyData::Ed25519(pk) => {
                let seed = Vec::<u8>::decode(&mut r).map_err(bad)?;
                let seed: [u8; 32] = seed.as_slice().try_into().map_err(|_| "Could not read the .ppk private key (wrong Ed25519 size)".to_string())?;
                KeypairData::Ed25519(Ed25519Keypair { public: *pk, private: Ed25519PrivateKey::from_bytes(&seed) })
            }
            KeyData::Ecdsa(pk) => {
                let d = Mpint::decode(&mut r).map_err(bad)?;
                let scalar = d.as_positive_bytes().ok_or("Could not read the .ppk private key (bad ECDSA value)")?;
                // As an SSH string of exactly the curve's size, for the key type's own decoder.
                let sized = |size: usize| -> Result<Vec<u8>, String> {
                    if scalar.len() > size {
                        return Err("Could not read the .ppk private key (bad ECDSA size)".into());
                    }
                    let mut v = (size as u32).to_be_bytes().to_vec();
                    v.extend(std::iter::repeat_n(0, size - scalar.len()));
                    v.extend_from_slice(scalar);
                    Ok(v)
                };
                match pk {
                    EcdsaPublicKey::NistP256(point) => KeypairData::Ecdsa(EcdsaKeypair::NistP256 {
                        public: *point,
                        private: EcdsaPrivateKey::<32>::decode(&mut sized(32)?.as_slice()).map_err(|e| e.to_string())?,
                    }),
                    EcdsaPublicKey::NistP384(point) => KeypairData::Ecdsa(EcdsaKeypair::NistP384 {
                        public: *point,
                        private: EcdsaPrivateKey::<48>::decode(&mut sized(48)?.as_slice()).map_err(|e| e.to_string())?,
                    }),
                    EcdsaPublicKey::NistP521(point) => KeypairData::Ecdsa(EcdsaKeypair::NistP521 {
                        public: *point,
                        private: EcdsaPrivateKey::<66>::decode(&mut sized(66)?.as_slice()).map_err(|e| e.to_string())?,
                    }),
                }
            }
            _ => return Err(format!("This kind of .ppk key ({}) is not supported: use RSA, Ed25519 or ECDSA", f.algorithm)),
        };
        let _ = r.remaining_len(); // the rest is padding
        PrivateKey::new(keypair, f.comment).map_err(|e| format!("Could not read the .ppk key: {}", e))
    }
}

#[cfg(test)]
mod tests;
