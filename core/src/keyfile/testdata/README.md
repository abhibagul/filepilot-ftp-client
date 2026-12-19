# Test keys (not secret)

Throwaway keys made only for `core/src/keyfile/tests.rs`. They protect
nothing and are used nowhere else. The passphrase of the protected ones is
`correct horse`.

- `*.ppk`, `rsa-pkcs1.pem`, `rsa-pkcs8*.pem`, `ed25519-pkcs8.pem`, `*.pub`:
  written by a Node script from PuTTY's published file format (v2 and v3,
  plain and protected), so the reader is checked against an independent
  implementation. `rsa.pub` and `ed25519.pub` are what they must give.
- `rsa-pkcs1-pass.pem`: `openssl rsa -aes128 -traditional` of `rsa-pkcs1.pem`.
- `openssh-*`, `keygen-rsa.pem`: `ssh-keygen`.
