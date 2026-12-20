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
