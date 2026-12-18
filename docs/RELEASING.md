# Releasing FilePilot

## How a release is made

1. Raise the version in `package.json` (and `package-lock.json`), `src-tauri/tauri.conf.json` and the `[workspace.package]` section of the root `Cargo.toml`. Versions only go up: installed apps ignore a lower one.
2. Commit, tag it `v<version>` and push both (`git push origin main v<version>`). The `publish` workflow builds Windows, macOS (Intel and Apple Silicon) and Linux installers and puts them in a **draft** release named `app-v<version>`.
3. Check the draft: it must contain `latest.json`. Write the release notes (installed apps show them under "What's new"), then publish it. Until it is published, "Check for updates" cannot find it.

If GitHub has no free macOS machines, the macOS jobs fail with "The job was not acquired by Runner". Open the run and choose **Re-run failed jobs** later; they add their files to the same draft.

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

**Plan: SignPath Foundation** (free for open-source projects; see [signpath.org/terms](https://signpath.org/terms.html)). What it requires, and where this project stands:

| Requirement | Status |
|---|---|
| OSI license for everything, no closed-source parts | MIT, see `LICENSE` |
| "Code signing policy" on the home page with the SignPath credit, team roles and privacy statement | README, sections *Code signing policy* and *Privacy* |
| The policy linked from download/release pages | release notes text in `release.yml` |
| Already released, functionality described on the download page | yes (GitHub releases, README) |
| Uninstaller | the NSIS installer adds one |
| Two-factor login for every team member on GitHub and SignPath | maintainer to check |
| Built by CI from this repository, each release approved by hand | GitHub Actions; approval in the SignPath dashboard |

Steps:

1. Apply at [signpath.org/apply](https://signpath.org/apply) with the repository URL. Approval is manual and not guaranteed.
2. Once approved, SignPath gives an organization ID, a project slug and a signing policy slug, and you create an API token. Add them as secrets (`SIGNPATH_API_TOKEN`) and variables (`SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_POLICY_SLUG`).
3. Then wire signing into `release.yml`. The Windows job must: build with `tauri-action` without uploading; upload the installer as a workflow artifact; sign it with `signpath/github-action-submit-signing-request` (waits for the manual approval); then **re-create the updater signature** of the signed installer with `npx tauri signer sign`, because signing changes the file and the old `.sig` would no longer match; and finally upload the installer, its `.sig` and the `latest.json` entry to the draft release. In the SignPath artifact configuration, set the product name to `FilePilot` and the product version to the release version, as SignPath requires.

If the application is refused:

- **Certum Open Source Code Signing** (about €69, for individual open-source developers in any country; cloud key "SimplySign"). Use it through `bundle.windows.signCommand` in `tauri.conf.json`, which signs during the build, so the updater signature stays right.
- **An OV code signing certificate** from another certificate authority (about $200–400/year), the same way.
- Azure Artifact Signing (formerly Trusted Signing) is only available to individuals in the USA and Canada.

SmartScreen still warns about a new certificate until enough people have installed signed builds; the warning fades over weeks of downloads.

### macOS

1. Join the Apple Developer Program ($99/year) and create a "Developer ID Application" certificate.
2. Add the secrets `APPLE_CERTIFICATE` (the .p12, base64), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, and for notarization `APPLE_ID`, `APPLE_PASSWORD` (an app-specific password) and `APPLE_TEAM_ID`.
3. Uncomment those lines in `.github/workflows/release.yml`.

## Plugin author kit

Two things for plugin authors live in `packages/` and are published apart from the app:

- `packages/plugin-types`: the npm package `filepilot-plugin-types` (the `FilePilotAPI` types and the `manifest.json` schema). The app shows the same types in its guide and writes them into "New plugin…" folders. When the plugin API changes, set its `version` to the app's and publish:

  ```sh
  cd packages/plugin-types
  npm publish
  ```

  The schema's `$id` is its raw GitHub address on `main`, so editors find it once it is pushed.

- `packages/plugin-starter`: the contents of the template repository `abhibagul/filepilot-plugin-starter`. "New plugin…" makes the same plugin. After changing it, copy the folder over the template repository's files and push. The first time: create the repository from this folder, then turn on *Template repository* in its settings.

CI type-checks the starter against the types and runs its tests (`packages/tsconfig.starter.json`, `node --test packages/plugin-starter/test/*.test.mjs`).

## Checks

The `ci` workflow runs on every push and pull request:

- type check, unit tests and a production build of the frontend, and the plugin starter's type check and tests;
- Rust tests on Windows, macOS and Linux;
- upload, download, resume, rename and delete round trips against real SFTP, FTP, FTPS and S3 servers (`tests/servers/docker-compose.yml`).

To run the server tests locally (needs Docker):

```sh
docker compose -f tests/servers/docker-compose.yml up -d --wait --wait-timeout 300
cargo test -p filepilot-core --test servers -- --ignored --test-threads=1
docker compose -f tests/servers/docker-compose.yml down -v
```
