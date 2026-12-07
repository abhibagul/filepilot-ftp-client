# Releasing FilePilot

## How a release is made

1. Raise the version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`.
2. Push to `main`. The `publish` workflow builds Windows, macOS (Intel and Apple Silicon) and Linux installers and puts them in a **draft** release named `app-v<version>`.
3. Check the draft, write the release notes (installed apps show them under "What's new"), then publish it.

Installed copies of FilePilot look at the latest published release twice a day. They offer the update when they find a newer version with a valid signature.

## Update signing (required)

Updates are signed with a private key. Installed apps only accept updates signed with the matching public key, which is in `src-tauri/tauri.conf.json` under `plugins.updater.pubkey`.

- The key pair was created with `npx tauri signer generate -w ~/.tauri/filepilot-updater.key`. The private key is `~/.tauri/filepilot-updater.key` on the maintainer's computer. It is not in this repository.
- Add it to GitHub: **Settings → Secrets and variables → Actions → New repository secret**:
  - `TAURI_SIGNING_PRIVATE_KEY`: the content of `filepilot-updater.key`.
  - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: leave unset (the key has no password), or set it if you create a new key with one.
- **Keep a backup of the private key** in a password manager. If it is lost, installed apps cannot be updated anymore. Users would then have to download a new installer manually, once a new key is in place.
- Without the secret, the `publish` workflow fails, because `bundle.createUpdaterArtifacts` is on.

## Code signing (recommended)

Unsigned installers work, but Windows SmartScreen warns "Windows protected your PC" and macOS refuses to open the app until the user allows it in System Settings.

### Windows

Options, cheapest first:

- **Azure Trusted Signing** (about $10/month; needs an organisation or an individual identity check). Use it through `bundle.windows.signCommand` in `tauri.conf.json` with the `trusted-signing-cli` tool; see the Tauri guide "Windows code signing".
- **An OV or EV code signing certificate** from a certificate authority (about $200–400/year). Put the certificate in the workflow as a secret and set `bundle.windows.certificateThumbprint`, or use `signCommand`.

SmartScreen still warns about a new certificate until enough people have installed signed builds.

### macOS

1. Join the Apple Developer Program ($99/year) and create a "Developer ID Application" certificate.
2. Add the secrets `APPLE_CERTIFICATE` (the .p12, base64), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, and for notarization `APPLE_ID`, `APPLE_PASSWORD` (an app-specific password) and `APPLE_TEAM_ID`.
3. Uncomment those lines in `.github/workflows/release.yml`.

## Checks

The `ci` workflow runs on every push and pull request:

- type check, unit tests and a production build of the frontend;
- Rust tests on Windows, macOS and Linux;
- upload, download, resume, rename and delete round trips against real SFTP, FTP, FTPS and S3 servers (`tests/servers/docker-compose.yml`).

To run the server tests locally (needs Docker):

```sh
docker compose -f tests/servers/docker-compose.yml up -d --wait --wait-timeout 300
cargo test -p filepilot-core --test servers -- --ignored --test-threads=1
docker compose -f tests/servers/docker-compose.yml down -v
```
