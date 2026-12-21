use super::*;

fn file(name: &str) -> String {
    std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/keyfile/testdata").join(name)).unwrap()
}

/// The public key line (no comment) a private key file gives.
fn public(name: &str, pass: Option<&str>) -> String {
    let line = public_key_line(&file(name), pass).unwrap_or_else(|e| panic!("{}: {}", name, e));
    line.split(' ').take(2).collect::<Vec<_>>().join(" ")
}

fn expected(name: &str) -> String {
    file(name).trim().split(' ').take(2).collect::<Vec<_>>().join(" ")
}

const PASS: Option<&str> = Some("correct horse");

#[test]
fn putty_keys_of_both_versions_open() {
    for v in [2, 3] {
        assert_eq!(public(&format!("rsa-v{v}.ppk"), None), expected("rsa.pub"));
        assert_eq!(public(&format!("ed25519-v{v}.ppk"), None), expected("ed25519.pub"));
        assert_eq!(public(&format!("rsa-v{v}-pass.ppk"), PASS), expected("rsa.pub"));
        assert_eq!(public(&format!("ed25519-v{v}-pass.ppk"), PASS), expected("ed25519.pub"));
    }
}

#[test]
fn putty_keys_say_when_the_passphrase_is_missing_or_wrong() {
    for v in [2, 3] {
        assert_eq!(parse_private_key(&file(&format!("rsa-v{v}-pass.ppk")), None).unwrap_err(), NEEDS_PASSPHRASE);
        assert_eq!(parse_private_key(&file(&format!("ed25519-v{v}-pass.ppk")), Some("nope")).unwrap_err(), WRONG_PASSPHRASE);
    }
    // A changed file does not pass its check.
    let damaged = file("rsa-v2.ppk").replace("Comment: rsa test", "Comment: changed");
    assert!(parse_private_key(&damaged, None).unwrap_err().contains("damaged"));
}

#[test]
fn pem_keys_open() {
    assert_eq!(public("rsa-pkcs1.pem", None), expected("rsa.pub"));
    assert_eq!(public("rsa-pkcs8.pem", None), expected("rsa.pub"));
    assert_eq!(public("rsa-pkcs8-pass.pem", PASS), expected("rsa.pub"));
    assert_eq!(public("rsa-pkcs1-pass.pem", PASS), expected("rsa.pub"));
    assert_eq!(public("ed25519-pkcs8.pem", None), expected("ed25519.pub"));
    assert_eq!(public("keygen-rsa.pem", None), expected("keygen-rsa.pem.pub"));
    assert_eq!(parse_private_key(&file("rsa-pkcs1-pass.pem"), None).unwrap_err(), NEEDS_PASSPHRASE);
    assert_eq!(parse_private_key(&file("rsa-pkcs8-pass.pem"), Some("nope")).unwrap_err(), WRONG_PASSPHRASE);
}

#[test]
fn openssh_keys_still_open() {
    assert_eq!(public("openssh-ed25519", None), expected("openssh-ed25519.pub"));
    assert_eq!(public("openssh-rsa-pass", PASS), expected("openssh-rsa-pass.pub"));
    assert_eq!(parse_private_key(&file("openssh-rsa-pass"), None).unwrap_err(), NEEDS_PASSPHRASE);
    assert_eq!(parse_private_key(&file("openssh-rsa-pass"), Some("nope")).unwrap_err(), WRONG_PASSPHRASE);
}

#[test]
fn other_text_is_not_taken_for_a_key() {
    assert!(parse_private_key("hello", None).unwrap_err().contains("does not look like a private key"));
    // Windows line endings and a byte-order mark are fine.
    // (From plain newlines: a Windows checkout may already have \r\n.)
    let crlf = format!("\u{feff}{}", file("openssh-ed25519").replace("\r\n", "\n").replace('\n', "\r\n"));
    assert!(parse_private_key(&crlf, None).is_ok());
}

/// A key saved for PuTTY or for OpenSSH opens again as the same key, without a passphrase.
#[test]
fn keys_convert_both_ways() {
    for (name, pass, public_file) in [
        ("rsa-v3-pass.ppk", PASS, "rsa.pub"),
        ("ed25519-v2.ppk", None, "ed25519.pub"),
        ("openssh-ed25519", None, "openssh-ed25519.pub"),
        ("openssh-rsa-pass", PASS, "openssh-rsa-pass.pub"),
        ("rsa-pkcs1.pem", None, "keygen-rsa.pem.pub"),
    ] {
        let key = parse_private_key(&file(name), pass).unwrap_or_else(|e| panic!("{}: {}", name, e));
        let ppk = to_ppk(&key).unwrap();
        assert!(ppk.starts_with("PuTTY-User-Key-File-3: ") && ppk.contains("Encryption: none"), "{}", name);
        assert_eq!(key_format(&ppk), Some(KeyFormat::Ppk));
        let openssh = to_openssh(&key).unwrap();
        assert_eq!(key_format(&openssh), Some(KeyFormat::OpenSsh));
        for text in [ppk, openssh] {
            let line = public_key_line(&text, None).unwrap_or_else(|e| panic!("{}: {}", name, e));
            let _ = public_file;
            assert_eq!(line.split(' ').take(2).collect::<Vec<_>>(), key.public_key().to_openssh().unwrap().split(' ').take(2).collect::<Vec<_>>(), "{}", name);
        }
    }
    assert_eq!(key_format("hello"), None);
    for (name, protected) in [("rsa-v3-pass.ppk", true), ("rsa-v2.ppk", false), ("rsa-pkcs1-pass.pem", true), ("rsa-pkcs8-pass.pem", true), ("rsa-pkcs8.pem", false), ("openssh-rsa-pass", true), ("openssh-ed25519", false)] {
        assert_eq!(is_protected(&file(name)), protected, "{}", name);
    }
}
