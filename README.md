# FilePilot — Multi-Protocol Desktop FTP/SFTP Client

[![Built with Tauri](https://img.shields.io/badge/built%20with-Tauri-blue.svg?logo=tauri)](https://tauri.app/)
[![React](https://img.shields.io/badge/UI-React%20%26%20TypeScript-blue.svg?logo=react)](https://react.dev/)
[![Rust](https://img.shields.io/badge/Core-Rust-brown.svg?logo=rust)](https://www.rust-lang.org/)

FilePilot is a modern, high-performance desktop file transfer client and CLI suite. Built on Tauri, React, and Rust, FilePilot delivers a secure and responsive split-pane file transfer experience for SFTP, FTP, FTPS, WebDAV, all major cloud object stores, and Google Drive, Dropbox and OneDrive.

## ⬇️ Download

Get the installer for Windows, macOS or Linux from the [latest release](https://github.com/abhibagul/filepilot-ftp-client/releases/latest). Once installed, FilePilot updates itself.

On Windows, a "Windows protected your PC" message can appear because the installer is not code-signed yet (see the [code signing policy](#-code-signing-policy)). Choose **More info → Run anyway** to install. To remove FilePilot, use *Settings → Apps* on Windows, delete it from *Applications* on macOS, or remove the package on Linux.

---

## ✨ Features

* **Multi-Backend support:** Integrated support for **SFTP** (via `russh`), **FTP/FTPS** (explicit and implicit TLS, via `suppaftp`), and **WebDAV / cloud object storage** (via `opendal`).
* **Cloud storage:** Native APIs for **Amazon S3**, **Alibaba Cloud OSS** (public, internal/VPC and accelerated endpoints), **Tencent COS**, **Huawei OBS**, **Google Cloud Storage** and **Azure Blob Storage**, plus presets for S3-compatible services: Cloudflare R2, Backblaze B2, Wasabi, DigitalOcean Spaces, Scaleway, Akamai/Linode, IDrive e2, Storj, Oracle Cloud and MinIO/Ceph. Multipart uploads, storage classes, server-side encryption (SSE-S3/KMS) and pre-signed share links.
* **Personal drives:** **Google Drive**, **Dropbox** and **Microsoft OneDrive** (personal and work/school) with browser sign-in (OAuth 2.0 + PKCE). Large files use each service's resumable upload sessions, in chunks, so memory use stays flat for any file size. Tokens are renewed automatically.
* **Safe transfers:** Uploads go to a temporary name and are renamed into place when complete; interrupted transfers resume where the protocol allows it.
* **SSH host key verification:** Trust-on-first-use with a warning when a server's key changes.
* **High-Performance Transfer Queue:** Fully async, multi-threaded transfer scheduling, queuing, and background workers written in Rust.
* **Modern GUI:** Clean, responsive dual-pane interface built with React, TypeScript, Vite, and Tailwind CSS.
* **Enterprise Profile Sync:** Seamless synchronization with corporate Vault microservices (`filepilot-enterprise-vault`) to fetch Connection Profiles securely over the intranet.
* **AI agents (MCP):** Claude Code, Claude Desktop, Cursor and other agents can browse, read and move files on the connections you allow, read-only unless you say otherwise, and run the workflows you choose. See [AI agents](#-ai-agents-mcp).
* **Command Line Interface (CLI):** `filepilot-cli` lists, downloads, uploads, moves and deletes files using the profiles saved in the app (same keychain entries and known hosts), for scripts and headless use.
* **Security & Encryption:** Local configuration and credentials stored with hardware-backed encryption using standard system keychains.
* **Plugins, isolated:** Plugins add connection types, workflow steps, commands, previews and panels from a GitHub-hosted catalogue, managed in the sidebar's *Plugins* view; their panels open in the side panel. Each runs in its own worker with no access to saved connections, passwords or the app; internet access is a permission shown before installing. A strict content security policy protects the window.
* **Scheduler, sync and automations:** Scheduled folder jobs that skip unchanged files, two-way Folder Sync with conflict review, and "when X happens, do Y" automations (notifications, webhooks, scripts).
* **Automatic updates:** Signed updates from GitHub releases, installed with one click.
* **Bring your sites along:** Import from FileZilla, WinSCP, PuTTY/KiTTY, Cyberduck, SecureFX/SecureCRT and CSV, with their saved passwords: FileZilla and WinSCP passwords protected by a master password are unlocked when you enter it, Cyberduck's are read from the system credential store. A connection without a saved password asks for it when you connect.
* **Organised connections:** Favourites and recent connections, groups (drag connections onto them), colour labels, and "production" servers that ask before files are deleted, overwritten, renamed or moved. Each site can open in its own server and local folders (or where you left off), copy a file's web URL, and a whole group can be tested at once.
* **Edit in your own editor:** open a server file in VS Code (or any editor); every save is uploaded automatically.
* **SSH key login in one step:** FilePilot creates an Ed25519 key, adds it to the server's `authorized_keys` (keeping a backup) and switches the connection to it once it works. `~/.ssh/config` hosts can be imported.
* **Picks up where you left off:** tabs and connections are restored at start, desktop notifications report finished transfers, scheduled jobs and new versions, and uploads are checked against the server's file size (each can be turned off in Settings).
* **Diagnostics and backup:** A rotating log file, "Copy diagnostics" for bug reports (secrets hidden), and export/import of all settings to move to another computer.

---

## 🛠️ Project Structure

The project is set up as a Cargo workspace:

* **`/src`**: React + TypeScript frontend application.
* **`/src-tauri`**: Tauri-Rust desktop application entry point, including system hooks and OS integration commands.
* **`/core`**: Rust workspace crate containing protocol providers, transfer scheduling, local SQLite profile database, and encryption algorithms.
* **`/cli`**: Rust command line utility for managing files and connection profiles from terminal environments.

---

## 🚀 Getting Started

### Prerequisites

Ensure you have the following installed on your machine:
* **Node.js** (v18+ recommended) & `npm`
* **Rust** compiler & `cargo` (v1.75+ recommended)
* Tauri pre-requisites:
  * *Windows:* Microsoft C++ Build Tools & WebView2.
  * *macOS:* Xcode command line tools.
  * *Linux:* `webkit2gtk`, `build-essential`, `curl`, `wget`, `libssl-dev`.

### Development Build

1. **Install Frontend Dependencies:**
   ```bash
   npm install
   ```

2. **Run in Development Mode (with hot-reload):**
   ```bash
   npm run tauri dev
   ```
   This command starts the Vite local server and compiles/opens the Tauri desktop app shell.

3. **Run the CLI Companion:**
   ```bash
   cargo run -p filepilot-cli -- --help
   cargo run -p filepilot-cli -- profiles
   cargo run -p filepilot-cli -- ls "My server" /var/www -l
   cargo run -p filepilot-cli -- get "My server" /var/www/site.zip ./
   cargo run -p filepilot-cli -- put "My bucket" ./build /releases/
   ```
   Profiles are named as in the app (or by id). If the app has a master password, the CLI asks for it, or reads it from `FILEPILOT_MASTER_PASSWORD`. Build a release binary with `cargo build -p filepilot-cli --release`.

### Production Build

To compile a production installer for your platform, run:
```bash
npm run tauri build
```
The compiled bundles (MSI/EXE for Windows, DMG/APP for macOS, DEB/AppImage for Linux) will be located in:
`target/release/bundle/`

Release builds also produce signed update packages, so they need the updater key: set `TAURI_SIGNING_PRIVATE_KEY` to the key file's path or content (see [docs/RELEASING.md](docs/RELEASING.md)). To build without it, add `--no-bundle` or `--config '{"bundle":{"createUpdaterArtifacts":false}}'`.

### Tests

```bash
npm test                       # frontend unit tests
cargo test --workspace         # Rust unit tests
# Round trips against real SFTP, FTP, FTPS and S3 servers (needs Docker):
docker compose -f tests/servers/docker-compose.yml up -d --wait --wait-timeout 300
cargo test -p filepilot-core --test servers -- --ignored --test-threads=1
```

### Google Drive, Dropbox and OneDrive sign-in

Each service needs an OAuth app ("client ID") registered by whoever distributes FilePilot. There are three ways to provide one:

1. **Built into the build** (recommended for releases): set these environment variables when compiling:
   `FILEPILOT_GDRIVE_CLIENT_ID`, `FILEPILOT_GDRIVE_CLIENT_SECRET`, `FILEPILOT_DROPBOX_CLIENT_ID` (optionally `FILEPILOT_DROPBOX_CLIENT_SECRET`), `FILEPILOT_ONEDRIVE_CLIENT_ID`.
2. **Per user**: in *Quick Connect → Cloud → Google Drive / Dropbox / OneDrive → Advanced*, enter a client ID (and secret) and tick *Use this app for all … connections*.
3. **Per connection**: the same fields with that box unticked.

Registering the apps:

* **Google**: Google Cloud Console → enable the *Google Drive API* → *APIs & Services → Credentials → Create credentials → OAuth client ID*, type **Desktop app**. Copy the client ID and secret. Publish the consent screen (or add test users) so others can sign in.
* **Dropbox**: App Console → *Create app* → *Scoped access*, *Full Dropbox*. Under *Permissions* enable `files.metadata.read/write`, `files.content.read/write` and `account_info.read`; under *OAuth 2 → Redirect URIs* add `http://localhost:53682/`.
* **Microsoft**: Entra admin center → *App registrations → New registration*, supported accounts *any organizational directory and personal Microsoft accounts*, platform **Mobile and desktop applications** with redirect URI `http://localhost`. Enable *Allow public client flows*. Add the delegated Graph permissions `Files.ReadWrite.All`, `User.Read` and `offline_access`.

Only the refresh token is stored, in the OS keychain (encrypted with the master password when one is set). FilePilot never sees the account password. Revoke access at any time from the account's security page. For testing, *Advanced → Use an access token instead of signing in* accepts a short-lived access token.

---

## 🤖 AI agents (MCP)

FilePilot includes a [Model Context Protocol](https://modelcontextprotocol.io) server, so AI agents can work with the servers and cloud storage saved in the app. Agents never see your passwords.

1. Open **Settings → AI agents** and turn on *Let AI agents use FilePilot*.
2. Click **Add** next to Claude Code, Claude Desktop or Cursor. For another app, copy the command (`FilePilot mcp`, or `filepilot-cli mcp`) or the JSON snippet into its MCP settings.
3. Choose what agents may do on each connection:
   * **Read only** (the default): list folders, read text files, search, and download.
   * **Ask me**: read, and change files after you allow each change in FilePilot (*Allow once*, *Allow for this session* or *Deny*).
   * **Read & write**: also upload, edit, create folders, rename and delete without asking.
   * **No access**: hidden from agents.

   Changes are only allowed one connection at a time, and never on connections marked as production. Optionally keep agents inside one folder of a connection (*Only inside*): paths outside it, `..` included, are refused.
4. Add the **local folders** agents may download into and upload from. Paths elsewhere on your computer are refused.
5. Choose which **workflows** agents may run, while FilePilot is open:
   * **Ask me** (the default): each run waits until you allow it in FilePilot, which shows the workflow and the agent's answers to its inputs.
   * **Run without asking**: the agent starts it when it needs to.
   * **Hidden**: agents do not see it.

   A run started by an agent is like one you start: it uses the workflow's own settings (a workflow changes servers marked as production only if you allowed that in the workflow), it is listed with the workflow's runs, and agents can ask for a test run, which changes nothing. Workflows allowed to change production servers ask you every time, never just once per session. The approval shows which connections the workflow works on: it uses them as you set it up, whatever agents may do on them.

   The agent gets the run's id at once, so you can take your time to answer: it follows the run, and can withdraw it before you answer or stop a run it started. Each call answers within 45 seconds; agent apps that follow MCP progress notifications can wait for a run up to 10 minutes in one call, with progress as it goes. Waiting for a workflow never holds up the agent's other calls.

Every tool call, including refused ones, is listed under **Activity** on the same page. Before an agent replaces or deletes anything, FilePilot keeps a copy on your computer, so each change can be **undone** from the list for a week. Changes whose copy would be over 100 MB are refused. Settings apply right away, also to agents that are already running.

The agent starts its own copy of FilePilot in the background (`FilePilot mcp`), which talks to the FilePilot app you have open. On Windows that copy lives in FilePilot's data folder (`mcp-server`), so an agent left open never blocks FilePilot's updates; FilePilot keeps it up to date. If Settings → AI agents shows **Update** next to an app, click it once. If your saved passwords are protected by a master password, FilePilot asks once per agent session whether the agent may open them, and the app must be unlocked. Without the app open, use connections without a saved password (SSH keys, cloud sign-ins) or set `FILEPILOT_MASTER_PASSWORD` in the agent's MCP settings.

Tools: `list_connections`, `list_directory`, `get_info`, `read_text_file`, `find_files`, `download`, `upload`, `write_text_file`, `create_folder`, `rename`, `delete`.

---

## 🔒 Enterprise Synchronization

FilePilot supports syncing connection profiles directly from your organization's Enterprise Vault:
1. Navigate to **Settings** -> **Enterprise Sync**.
2. Enter the host URL pointing to your deployment of the [FilePilot Enterprise Vault](https://github.com/abhibagul/filepilot-enterprise-vault).
3. Provide your secure authentication token.
4. Click **Sync Profiles Now** to update your connection bookmarks dynamically.

---

## 🔐 Privacy

FilePilot does not collect or send usage data, analytics or crash reports. It connects only to:

* **The servers and cloud accounts you add**, and the Enterprise Vault, webhooks or plugins you set up.
* **GitHub, to check for updates**: shortly after start and then twice a day it downloads the release information file of this repository. Nothing about you or your files is sent; like any web request, GitHub sees your IP address. Turn it off in *Settings → About → Check for updates automatically*.
* **GitHub, for the plugin catalogue**: only when you open *Plugins* in the sidebar, and a plugin's release file when you open the page of a plugin you have not installed (to show its README and features; checked against the catalogue, never run).

AI agents you connect (*Settings → AI agents*) receive the file names and file contents they ask for, within the access you give them; what they do with it is up to the agent's provider. Access is off until you turn it on.

Logs and diagnostics stay on your computer; *Copy diagnostics* only copies them to your clipboard, with passwords and tokens removed. Plugins you install may connect elsewhere only if they ask for the **network** permission, which is shown before installing.

## ✍️ Code signing policy

Windows releases will be signed once the application to SignPath Foundation is approved. Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

* Committers and reviewers: [abhibagul](https://github.com/abhibagul) (repository owner). Pull requests from anyone else are reviewed by the owner before merging.
* Approvers: [abhibagul](https://github.com/abhibagul). Every release is approved by hand before it is signed.

Only installers built by this repository's GitHub Actions workflow from its own source code are signed. See [Privacy](#-privacy) for what FilePilot sends over the network.

## 📄 License

FilePilot is released under the [MIT License](LICENSE).
