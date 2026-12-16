//! SSH key login setup: create an Ed25519 key pair and add its public key to
//! a server's ~/.ssh/authorized_keys over SFTP.

use crate::provider::{ProviderError, TransferProvider};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// A new Ed25519 key pair in OpenSSH format: (private key, public key line).
pub fn generate_ed25519(comment: &str) -> Result<(String, String), String> {
    use ssh_key::{rand_core::OsRng, Algorithm, LineEnding, PrivateKey};
    let mut key = PrivateKey::random(&mut OsRng, Algorithm::Ed25519).map_err(|e| e.to_string())?;
    key.set_comment(comment);
    let private = key.to_openssh(LineEnding::LF).map_err(|e| e.to_string())?.to_string();
    let public = key.public_key().to_openssh().map_err(|e| e.to_string())?;
    Ok((private, public))
}

/// "type base64" of a public key line (ignoring options and comment).
fn key_id(line: &str) -> Option<String> {
    let parts: Vec<&str> = line.split_whitespace().collect();
    let i = parts.iter().position(|p| p.starts_with("ssh-") || p.starts_with("ecdsa-") || p.starts_with("sk-"))?;
    Some(format!("{} {}", parts[i], parts.get(i + 1)?))
}

async fn read_all(p: &dyn TransferProvider, path: &str) -> Option<String> {
    let mut r = p.read_file(path, 0).await.ok()?;
    let mut s = String::new();
    r.read_to_string(&mut s).await.ok()?;
    Some(s)
}

async fn write_all(p: &dyn TransferProvider, path: &str, text: &str) -> Result<(), ProviderError> {
    let bytes = text.as_bytes();
    let mut w = p.write_file(path, 0, Some(bytes.len() as u64)).await?;
    w.write_all(bytes).await.map_err(|e| ProviderError::Other(e.to_string()))?;
    w.shutdown().await.map_err(|e| ProviderError::Other(e.to_string()))?;
    Ok(())
}

/// Add `public_line` to `<home>/.ssh/authorized_keys` (creating the folder
/// and file with the permissions sshd requires). The file is never edited in
/// place: a new copy is written and checked, the old one is kept as
/// authorized_keys.filepilot-backup, then the new one is moved into place.
/// Returns false if the key was already there.
pub async fn install_authorized_key(p: &dyn TransferProvider, home: &str, public_line: &str) -> Result<bool, String> {
    let id = key_id(public_line).ok_or("That is not an SSH public key.")?;
    let base = home.trim_end_matches('/');
    let join = |rest: &str| if base.is_empty() || base == "." { rest.to_string() } else { format!("{}/{}", base, rest) };
    let dir = join(".ssh");
    let file = join(".ssh/authorized_keys");
    let tmp = join(".ssh/authorized_keys.filepilot-new");
    let backup = join(".ssh/authorized_keys.filepilot-backup");

    if p.stat(&dir).await.is_err() {
        p.mkdir(&dir, false).await.map_err(|e| format!("Could not create {}: {}", dir, e))?;
        let _ = p.set_permissions(&dir, "700").await;
    }
    let existing = read_all(p, &file).await;
    let current = existing.clone().unwrap_or_default();
    if current.lines().any(|l| key_id(l).as_deref() == Some(id.as_str())) {
        return Ok(false);
    }
    let mut next = current.clone();
    if !next.is_empty() && !next.ends_with('\n') {
        next.push('\n');
    }
    next.push_str(public_line.trim());
    next.push('\n');

    write_all(p, &tmp, &next).await.map_err(|e| format!("Could not write {}: {}", tmp, e))?;
    let written = p.stat(&tmp).await.ok().and_then(|s| s.size);
    if written.is_some_and(|n| n != next.len() as u64) {
        let _ = p.delete_file(&tmp).await;
        return Err("The new authorized_keys file was not written completely; nothing was changed.".into());
    }
    let _ = p.set_permissions(&tmp, "600").await;

    if existing.is_some() {
        let _ = p.delete_file(&backup).await;
        p.rename(&file, &backup)
            .await
            .map_err(|e| format!("Could not keep a backup of authorized_keys: {}", e))?;
    }
    if let Err(e) = p.rename(&tmp, &file).await {
        if existing.is_some() {
            let _ = p.rename(&backup, &file).await;
        }
        return Err(format!("Could not put the new authorized_keys in place (nothing was changed): {}", e));
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::provider::local::LocalProvider;

    #[test]
    fn generates_openssh_keys() {
        let (private, public) = generate_ed25519("me@test").unwrap();
        assert!(private.starts_with("-----BEGIN OPENSSH PRIVATE KEY-----"));
        assert!(public.starts_with("ssh-ed25519 "));
        assert!(public.ends_with(" me@test"));
        assert!(ssh_key::PrivateKey::from_openssh(&private).is_ok());
    }

    #[test]
    fn recognises_keys_with_options() {
        assert_eq!(key_id("ssh-ed25519 AAAA me").as_deref(), Some("ssh-ed25519 AAAA"));
        assert_eq!(key_id("no-pty,from=\"x\" ssh-rsa BBBB c").as_deref(), Some("ssh-rsa BBBB"));
        assert_eq!(key_id("# comment"), None);
    }

    #[tokio::test]
    async fn installs_once_and_keeps_existing_keys() {
        let home = std::env::temp_dir().join(format!("fp-keys-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&home).unwrap();
        let home_s = home.to_string_lossy().replace('\\', "/");
        let p = LocalProvider::new();
        let (_, public) = generate_ed25519("a").unwrap();

        assert_eq!(install_authorized_key(&p, &home_s, &public).await, Ok(true));
        assert_eq!(install_authorized_key(&p, &home_s, &public).await, Ok(false));
        let (_, second) = generate_ed25519("b").unwrap();
        std::fs::write(home.join(".ssh/authorized_keys"), "ssh-rsa EXISTING old-key").unwrap();
        assert_eq!(install_authorized_key(&p, &home_s, &second).await, Ok(true));
        let text = std::fs::read_to_string(home.join(".ssh/authorized_keys")).unwrap();
        assert_eq!(text, format!("ssh-rsa EXISTING old-key\n{}\n", second));
        assert!(home.join(".ssh/authorized_keys.filepilot-backup").exists());
        let _ = std::fs::remove_dir_all(&home);
    }
}
