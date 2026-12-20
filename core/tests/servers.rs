//! Round trips against real servers (SFTP, FTP, FTPS, S3-compatible) started from
//! tests/servers/docker-compose.yml. Ignored by default:
//!
//!   docker compose -f tests/servers/docker-compose.yml up -d --wait --wait-timeout 300
//!   cargo test -p filepilot-core --test servers -- --ignored --test-threads=1
//!
//! Each test uploads files of several sizes and names, reads them back
//! (whole and from an offset), renames, lists, resumes an upload where the
//! protocol supports it, and cleans up.

use filepilot_core::provider::registry::ProviderRegistry;
use filepilot_core::provider::{ConnectionConfig, EntryType, Protocol, TransferProvider};
use std::collections::HashMap;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn config(protocol: Protocol, host: &str, port: u16, user: &str, pass: &str, options: &[(&str, &str)]) -> ConnectionConfig {
    ConnectionConfig {
        protocol,
        host: host.to_string(),
        port: Some(port),
        username: Some(user.to_string()),
        credential_id: Some(pass.to_string()),
        options: options.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect::<HashMap<_, _>>(),
    }
}

/// Deterministic test data (not all zeros, so offsets are really checked).
fn data(len: usize, seed: u8) -> Vec<u8> {
    (0..len).map(|i| ((i * 31 + seed as usize) % 251) as u8).collect()
}

async fn put(p: &dyn TransferProvider, path: &str, bytes: &[u8]) {
    let mut w = p.write_file(path, 0, Some(bytes.len() as u64)).await.unwrap_or_else(|e| panic!("write {}: {}", path, e));
    for chunk in bytes.chunks(64 * 1024) {
        w.write_all(chunk).await.unwrap();
    }
    w.shutdown().await.unwrap_or_else(|e| panic!("finish {}: {}", path, e));
}

async fn get(p: &dyn TransferProvider, path: &str, offset: u64) -> Vec<u8> {
    let mut r = p.read_file(path, offset).await.unwrap_or_else(|e| panic!("read {}: {}", path, e));
    let mut out = Vec::new();
    r.read_to_end(&mut out).await.unwrap();
    out
}

async fn connect(cfg: &ConnectionConfig) -> Box<dyn TransferProvider> {
    let mut p = ProviderRegistry::create(cfg.protocol).unwrap();
    // Servers can take a moment after their health check passes to accept logins.
    let mut last = None;
    for _ in 0..10 {
        match p.connect(cfg).await {
            Ok(()) => return p,
            Err(e) => last = Some(e),
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    panic!("could not connect to {:?} at {}: {:?}", cfg.protocol, cfg.host, last);
}

async fn round_trip(cfg: ConnectionConfig, base: &str) {
    let p = connect(&cfg).await;
    let caps = p.capabilities();
    let dir = format!("{}/fp-test-{}", base.trim_end_matches('/'), uuid::Uuid::new_v4());
    p.mkdir(&dir, true).await.unwrap_or_else(|e| panic!("mkdir {}: {}", dir, e));

    let files: Vec<(String, Vec<u8>)> = vec![
        (format!("{}/empty.txt", dir), Vec::new()),
        (format!("{}/small.txt", dir), b"hello from FilePilot\n".to_vec()),
        (format!("{}/with space and ünïcode.bin", dir), data(70_000, 3)),
        (format!("{}/big.bin", dir), data(3 * 1024 * 1024 + 17, 7)),
    ];
    for (path, bytes) in &files {
        put(p.as_ref(), path, bytes).await;
        let st = p.stat(path).await.unwrap_or_else(|e| panic!("stat {}: {}", path, e));
        assert_eq!(st.entry_type, EntryType::File, "{}", path);
        assert_eq!(st.size, Some(bytes.len() as u64), "size of {}", path);
        assert_eq!(&get(p.as_ref(), path, 0).await, bytes, "content of {}", path);
    }

    // Reading from an offset (resumed download).
    if caps.can_resume {
        let (path, bytes) = &files[3];
        let from = 1_000_003usize;
        assert_eq!(get(p.as_ref(), path, from as u64).await, bytes[from..].to_vec(), "ranged read");
    }

    // Appending (resumed upload).
    if caps.can_append {
        let path = format!("{}/resumed.bin", dir);
        let whole = data(200_000, 11);
        put(p.as_ref(), &path, &whole[..120_000]).await;
        let mut w = p.write_file(&path, 120_000, Some(whole.len() as u64)).await.unwrap();
        w.write_all(&whole[120_000..]).await.unwrap();
        w.shutdown().await.unwrap();
        assert_eq!(get(p.as_ref(), &path, 0).await, whole, "resumed upload");
    }

    // Setting the time or the permissions changes only that: the content stays
    // (SFTP once sent size 0 along with them, emptying the file).
    let (path, bytes) = &files[1];
    if caps.can_set_modified {
        let when = chrono::DateTime::parse_from_rfc3339("2024-05-06T07:08:09Z").unwrap().with_timezone(&chrono::Utc);
        p.set_modified(path, when).await.unwrap_or_else(|e| panic!("set_modified {}: {}", path, e));
        let st = p.stat(path).await.unwrap();
        assert_eq!(st.modified.map(|m| m.timestamp()), Some(when.timestamp()), "modified time of {}", path);
        assert_eq!(st.size, Some(bytes.len() as u64), "size after set_modified");
        assert_eq!(&get(p.as_ref(), path, 0).await, bytes, "content after set_modified");
    }
    if caps.can_chmod {
        match p.set_permissions(path, "640").await {
            Ok(()) => {}
            // Many FTP servers refuse SITE CHMOD (the test server does); that is
            // reported, and the file must still be intact.
            Err(e) if cfg.protocol != Protocol::Sftp => eprintln!("chmod refused by the server: {}", e),
            Err(e) => panic!("chmod {}: {}", path, e),
        }
        let st = p.stat(path).await.unwrap();
        assert_eq!(st.size, Some(bytes.len() as u64), "size after chmod");
        assert_eq!(&get(p.as_ref(), path, 0).await, bytes, "content after chmod");
        // FTP listings do not report permissions reliably; SFTP does.
        if cfg.protocol == Protocol::Sftp {
            assert_eq!(st.permissions.as_deref(), Some("-rw-r-----"), "permissions after chmod");
        }
    }

    // Listing shows every file with its size.
    let listing = p.list_dir(&dir).await.unwrap();
    for (path, bytes) in &files {
        let name = path.rsplit('/').next().unwrap();
        let entry = listing
            .iter()
            .find(|e| e.name == name)
            .unwrap_or_else(|| panic!("{} missing from listing {:?}", name, listing.iter().map(|e| &e.name).collect::<Vec<_>>()));
        assert_eq!(entry.size, Some(bytes.len() as u64), "listed size of {}", name);
        // FTP listings carry exact times (MLSD), as the file's own (MDTM): with
        // LIST's minutes, syncs copied unchanged files again.
        if matches!(cfg.protocol, Protocol::Ftp | Protocol::Ftps) {
            let st = p.stat(path).await.unwrap();
            assert_eq!(entry.modified, st.modified, "listed time of {}", name);
        }
    }

    // Overwrite replaces content entirely.
    let (small, _) = &files[1];
    put(p.as_ref(), small, b"x").await;
    assert_eq!(get(p.as_ref(), small, 0).await, b"x".to_vec(), "overwrite");

    // Rename, nested folders, delete.
    let renamed = format!("{}/renamed.txt", dir);
    p.rename(small, &renamed).await.unwrap();
    assert!(p.stat(small).await.is_err(), "old name gone after rename");
    assert_eq!(get(p.as_ref(), &renamed, 0).await, b"x".to_vec());
    let nested = format!("{}/a/b/c", dir);
    p.mkdir(&nested, true).await.unwrap();
    put(p.as_ref(), &format!("{}/deep.txt", nested), b"deep").await;
    p.delete_file(&renamed).await.unwrap();
    assert!(p.stat(&renamed).await.is_err(), "deleted file gone");

    p.rmdir(&dir, true).await.unwrap_or_else(|e| panic!("rmdir {}: {}", dir, e));
    let parent = p.list_dir(base).await.unwrap();
    assert!(!parent.iter().any(|e| dir.ends_with(&e.name)), "test folder removed");
}

#[tokio::test]
#[ignore]
async fn sftp() {
    round_trip(
        config(Protocol::Sftp, "127.0.0.1", 2222, "tester", "password", &[("host_key_policy", "accept_any")]),
        "/upload",
    )
    .await;
}

/// SFTP reads big files with several requests in flight: in order, from an
/// offset, and on to the end of a file that grew after its size was looked at.
#[tokio::test]
#[ignore]
async fn sftp_read_ahead() {
    let cfg = config(Protocol::Sftp, "127.0.0.1", 2222, "tester", "password", &[("host_key_policy", "accept_any")]);
    let p = connect(&cfg).await;
    let path = format!("/upload/fp-readahead-{}.bin", std::process::id());
    let small = data(2 * 1024 * 1024 + 5, 21);
    put(p.as_ref(), &path, &small).await;
    assert_eq!(get(p.as_ref(), &path, 0).await, small, "whole");
    assert_eq!(get(p.as_ref(), &path, 300_001).await, small[300_001..].to_vec(), "from an offset");
    // Looked at (its size remembered), then made bigger: all of it is read.
    p.stat(&path).await.unwrap();
    let grown = data(5 * 1024 * 1024 + 123, 22);
    put(p.as_ref(), &path, &grown).await;
    p.stat(&path).await.unwrap();
    let bigger = data(6 * 1024 * 1024 + 9, 23);
    {
        // Grows without a fresh look: the remembered size is stale.
        let mut w = p.write_file(&path, 0, None).await.unwrap();
        w.write_all(&bigger).await.unwrap();
        w.shutdown().await.unwrap();
    }
    assert_eq!(get(p.as_ref(), &path, 0).await.len(), bigger.len(), "read on past a stale size");
    assert_eq!(get(p.as_ref(), &path, 0).await, bigger, "content past a stale size");
    p.delete_file(&path).await.unwrap();
}

#[tokio::test]
#[ignore]
async fn ftp() {
    round_trip(config(Protocol::Ftp, "127.0.0.1", 2121, "tester", "password", &[]), "/").await;
}

#[tokio::test]
#[ignore]
async fn ftps_explicit_tls() {
    round_trip(
        config(
            Protocol::Ftps,
            "127.0.0.1",
            2121,
            "tester",
            "password",
            &[("ftps_mode", "explicit"), ("ftps_accept_invalid_certs", "true")],
        ),
        "/",
    )
    .await;
}

#[tokio::test]
#[ignore]
async fn s3_compatible() {
    round_trip(
        config(
            Protocol::S3,
            "filepilot-test",
            9090,
            "tester",
            "password123",
            &[("endpoint", "http://127.0.0.1:9090"), ("region", "us-east-1")],
        ),
        "/",
    )
    .await;
}

#[tokio::test]
#[ignore]
async fn wrong_password_is_reported() {
    let cfg = config(Protocol::Sftp, "127.0.0.1", 2222, "tester", "wrong", &[("host_key_policy", "accept_any")]);
    let mut p = ProviderRegistry::create(cfg.protocol).unwrap();
    let err = p.connect(&cfg).await.err().expect("login with a wrong password must fail");
    let text = err.to_string().to_lowercase();
    assert!(text.contains("auth") || text.contains("password") || text.contains("denied"), "unclear error: {}", text);
}
