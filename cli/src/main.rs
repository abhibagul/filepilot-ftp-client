//! FilePilot CLI: scriptable transfers with the profiles saved in the
//! FilePilot app (same database, same OS keychain entries, same known-hosts
//! file).
//!
//! Profiles are referred to by name (case-insensitive) or id. When the app
//! has a master password, it is read from `FILEPILOT_MASTER_PASSWORD` or
//! asked for interactively.

use anyhow::{anyhow, bail, Context, Result};
use clap::{Parser, Subcommand};
use filepilot_core::credentials::{self, crypto};
use filepilot_core::db::connection_profiles::{self, ConnectionProfile};
use filepilot_core::provider::local::LocalProvider;
use filepilot_core::provider::oauth::{self, OAuthService};
use filepilot_core::provider::registry::ProviderRegistry;
use filepilot_core::provider::{ConnectionConfig, EntryType, TransferProvider};
use filepilot_core::transfer::{TransferEngine, TransferProgress, TransferStatus};
use sqlx::SqlitePool;
use std::io::Write;
use std::path::Path;
use std::sync::{Arc, OnceLock};
use tokio::sync::mpsc;

/// Must match the GUI's master-password check value.
const VERIFY_PLAINTEXT: &str = "filepilot-master-password-test";

/// FilePilot command-line companion. Uses the connection profiles saved in
/// the FilePilot app.
#[derive(Parser)]
#[command(name = "filepilot-cli", version, about)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// List saved connection profiles
    Profiles,
    /// List a remote directory
    Ls {
        /// Profile name or id
        profile: String,
        /// Remote directory (default: the login folder; "/" on cloud storage)
        #[arg(default_value = ".")]
        path: String,
        /// Long listing with size, date and permissions
        #[arg(short, long)]
        long: bool,
    },
    /// Download a file or folder
    Get {
        profile: String,
        /// Remote file or folder
        remote: String,
        /// Local destination (default: current directory, same name)
        local: Option<String>,
    },
    /// Upload a file or folder
    Put {
        profile: String,
        /// Local file or folder
        local: String,
        /// Remote destination (default: the login folder, same name)
        remote: Option<String>,
    },
    /// Create a remote directory (with parents)
    Mkdir { profile: String, path: String },
    /// Delete a remote file, or a folder with -r
    Rm {
        profile: String,
        path: String,
        /// Delete a folder and everything in it
        #[arg(short, long)]
        recursive: bool,
    },
    /// Rename or move a remote file or folder
    Mv { profile: String, from: String, to: String },
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_env("FILEPILOT_LOG")
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("warn")),
        )
        .with_writer(std::io::stderr)
        .init();

    if let Err(e) = run(Cli::parse()).await {
        eprintln!("error: {:#}", e);
        std::process::exit(1);
    }
}

async fn run(cli: Cli) -> Result<()> {
    let db_path = filepilot_core::paths::app_data_dir().join("filepilot.db");
    if !db_path.exists() {
        bail!("No FilePilot data found at {} (start the app once first)", db_path.display());
    }
    let pool = filepilot_core::db::init_db(&db_path)
        .await
        .map_err(|e| anyhow!("Opening {}: {}", db_path.display(), e))?;
    let secrets = Secrets::new(pool.clone());

    match cli.command {
        Commands::Profiles => {
            let profiles = connection_profiles::list_profiles(&pool)
                .await
                .map_err(|e| anyhow!("{}", e))?;
            if profiles.is_empty() {
                println!("No saved profiles.");
            }
            for p in profiles {
                let label = p.options.get("provider_label").cloned().unwrap_or_else(|| p.protocol.to_string());
                let user = p.username.as_deref().map(|u| format!("{}@", u)).unwrap_or_default();
                let port = p.port.map(|n| format!(":{}", n)).unwrap_or_default();
                println!("{:<28} {:<22} {}{}{}", p.name, label, user, p.host, port);
            }
        }
        Commands::Ls { profile, path, long } => {
            let remote = connect(&pool, &secrets, &profile).await?;
            let path = if path == "." { remote.resolve_path(".").await? } else { path };
            for e in remote.list_dir(&path).await? {
                let is_dir = e.entry_type == EntryType::Directory;
                let name = if is_dir { format!("{}/", e.name) } else { e.name.clone() };
                if long {
                    let size = e.size.map(human_size).unwrap_or_else(|| "-".into());
                    let date = e
                        .modified
                        .map(|d| d.format("%Y-%m-%d %H:%M").to_string())
                        .unwrap_or_else(|| "-".into());
                    println!("{:<10} {:>9}  {}  {}", e.permissions.as_deref().unwrap_or(""), size, date, name);
                } else {
                    println!("{}", name);
                }
            }
        }
        Commands::Get { profile, remote, local } => {
            let source = connect(&pool, &secrets, &profile).await?;
            let entry = source.stat(&remote).await?;
            let name = base_name(&remote).ok_or_else(|| anyhow!("Cannot download the root folder as a whole; name a folder"))?;
            let target = match local {
                Some(l) if Path::new(&l).is_dir() => Path::new(&l).join(name),
                Some(l) => Path::new(&l).to_path_buf(),
                None => std::env::current_dir()?.join(name),
            };
            let target = target.to_string_lossy().to_string();
            let is_dir = entry.entry_type == EntryType::Directory;
            transfer(source.as_ref(), &LocalProvider::new(), &remote, &target, is_dir).await?;
            println!("Downloaded to {}", target);
        }
        Commands::Put { profile, local, remote } => {
            let meta = std::fs::metadata(&local).with_context(|| format!("Reading {}", local))?;
            let dest = connect(&pool, &secrets, &profile).await?;
            let name = Path::new(&local)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .ok_or_else(|| anyhow!("Invalid local path"))?;
            let target = match remote {
                // An existing remote folder receives the file inside it.
                Some(r) if r.ends_with('/') => format!("{}{}", r, name),
                Some(r) => match dest.stat(&r).await {
                    Ok(e) if e.entry_type == EntryType::Directory => format!("{}/{}", r.trim_end_matches('/'), name),
                    _ => r,
                },
                // Like the app: start in the login (home) folder, not "/",
                // which most servers don't let users write to.
                None => {
                    let home = dest.resolve_path(".").await.unwrap_or_else(|_| "/".to_string());
                    format!("{}/{}", home.trim_end_matches('/'), name)
                }
            };
            transfer(&LocalProvider::new(), dest.as_ref(), &local, &target, meta.is_dir()).await?;
            println!("Uploaded to {}", target);
        }
        Commands::Mkdir { profile, path } => {
            connect(&pool, &secrets, &profile).await?.mkdir(&path, true).await?;
        }
        Commands::Rm { profile, path, recursive } => {
            let remote = connect(&pool, &secrets, &profile).await?;
            let entry = remote.stat(&path).await?;
            if entry.entry_type == EntryType::Directory {
                remote.rmdir(&path, recursive).await?;
            } else {
                remote.delete_file(&path).await?;
            }
        }
        Commands::Mv { profile, from, to } => {
            connect(&pool, &secrets, &profile).await?.rename(&from, &to).await?;
        }
    }
    Ok(())
}

fn base_name(path: &str) -> Option<String> {
    path.trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
}

fn human_size(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "K", "M", "G", "T"];
    let mut v = bytes as f64;
    let mut i = 0;
    while v >= 1024.0 && i < UNITS.len() - 1 {
        v /= 1024.0;
        i += 1;
    }
    if i == 0 {
        format!("{}", bytes)
    } else {
        format!("{:.1}{}", v, UNITS[i])
    }
}

/// Run one transfer, printing progress to stderr.
async fn transfer(
    source: &dyn TransferProvider,
    dest: &dyn TransferProvider,
    from: &str,
    to: &str,
    is_dir: bool,
) -> Result<()> {
    let (tx, mut rx) = mpsc::unbounded_channel::<TransferProgress>();
    let printer = tokio::spawn(async move {
        let interactive = std::io::IsTerminal::is_terminal(&std::io::stderr());
        let mut last_error = None;
        while let Some(p) = rx.recv().await {
            if p.status == TransferStatus::Failed {
                last_error = p.error.clone();
            }
            if interactive && p.status == TransferStatus::InProgress {
                let pct = p
                    .total_bytes
                    .filter(|t| *t > 0)
                    .map(|t| format!("{:>3}%", p.transferred_bytes * 100 / t))
                    .unwrap_or_else(|| "    ".into());
                eprint!(
                    "\r{} {:>9} {:>9}/s   ",
                    pct,
                    human_size(p.transferred_bytes),
                    human_size(p.speed_bps)
                );
                let _ = std::io::stderr().flush();
            }
        }
        if interactive {
            eprint!("\r{:40}\r", "");
        }
        last_error
    });

    let engine = TransferEngine::new();
    let result = if is_dir {
        engine.transfer_dir(source, dest, from, to, "cli", tx, None).await
    } else {
        engine.transfer_file(source, dest, from, to, "cli", tx, None).await
    };
    let reported = printer.await.ok().flatten();
    result.map_err(|e| anyhow!(reported.unwrap_or_else(|| e.to_string())))
}

// ── Profiles and secrets ───────────────────────────────────────────────

async fn find_profile(pool: &SqlitePool, wanted: &str) -> Result<ConnectionProfile> {
    let profiles = connection_profiles::list_profiles(pool)
        .await
        .map_err(|e| anyhow!("{}", e))?;
    if let Some(p) = profiles.iter().find(|p| p.id == wanted) {
        return Ok(p.clone());
    }
    let matches: Vec<&ConnectionProfile> = profiles.iter().filter(|p| p.name.eq_ignore_ascii_case(wanted)).collect();
    match matches.as_slice() {
        [one] => Ok((*one).clone()),
        [] => bail!("No profile named '{}' (see `filepilot-cli profiles`)", wanted),
        _ => bail!("Several profiles are named '{}'; use the profile id instead", wanted),
    }
}

/// Reads saved secrets, decrypting them with the master password when the
/// app has one.
struct Secrets {
    pool: SqlitePool,
    master: tokio::sync::OnceCell<Option<String>>,
}

/// Master password for the rotation hook (which runs outside async code).
static MASTER: OnceLock<Option<String>> = OnceLock::new();

impl Secrets {
    fn new(pool: SqlitePool) -> Self {
        Self {
            pool,
            master: tokio::sync::OnceCell::new(),
        }
    }

    async fn master_password(&self) -> Result<Option<String>> {
        self.master
            .get_or_try_init(|| async {
                let verify: Option<(String,)> =
                    sqlx::query_as("SELECT value FROM app_settings WHERE key = 'master_password_verify'")
                        .fetch_optional(&self.pool)
                        .await?;
                let Some((verify,)) = verify else {
                    let _ = MASTER.set(None);
                    return Ok(None);
                };
                let password = match std::env::var("FILEPILOT_MASTER_PASSWORD") {
                    Ok(p) if !p.is_empty() => p,
                    _ => rpassword::prompt_password("FilePilot master password: ")
                        .context("Reading the master password (or set FILEPILOT_MASTER_PASSWORD)")?,
                };
                match crypto::decrypt(&verify, &password) {
                    Ok(v) if v == VERIFY_PLAINTEXT => {
                        let _ = MASTER.set(Some(password.clone()));
                        Ok(Some(password))
                    }
                    _ => bail!("Wrong master password"),
                }
            })
            .await
            .cloned()
    }

    /// `Ok(None)` when the keychain has no entry for `id`.
    async fn read(&self, id: &str) -> Result<Option<String>> {
        let Ok(raw) = credentials::get_credential(id) else { return Ok(None) };
        if !crypto::looks_encrypted(&raw) {
            return Ok(Some(raw));
        }
        let Some(master) = self.master_password().await? else {
            return Ok(Some(raw));
        };
        crypto::decrypt(&raw, &master)
            .map(Some)
            .map_err(|e| anyhow!("Decrypting a saved secret failed: {}", e))
    }
}

async fn read_setting(pool: &SqlitePool, key: &str) -> Option<String> {
    sqlx::query_as::<_, (String,)>("SELECT value FROM app_settings WHERE key = ?")
        .bind(key)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
        .map(|r| r.0)
        .filter(|v| !v.trim().is_empty())
}

/// Connect to a saved profile, the same way the app does.
async fn connect(pool: &SqlitePool, secrets: &Secrets, name: &str) -> Result<Box<dyn TransferProvider>> {
    let profile = find_profile(pool, name).await?;
    let password = match profile.credential_id.as_deref().filter(|c| !c.is_empty()) {
        Some(id) => Some(secrets.read(id).await?.ok_or_else(|| {
            anyhow!(
                "The saved password of '{}' is missing from the system keychain; edit the profile in the app",
                profile.name
            )
        })?),
        None => None,
    };

    let mut options = profile.options.clone();
    if let Some(list) = options.remove("secret_options") {
        for key in list.split(',').filter(|k| !k.is_empty()) {
            if !options.contains_key(key) {
                if let Some(v) = secrets.read(&format!("{}#{}", profile.id, key)).await? {
                    options.insert(key.to_string(), v);
                }
            }
        }
    }

    if let Some(service) = OAuthService::from_protocol(profile.protocol) {
        let has_own = options.get("client_id").is_some_and(|v| !v.trim().is_empty());
        if !has_own {
            let key = |f: &str| format!("oauth_{}_{}", service.key(), f);
            if let Some(id) = read_setting(pool, &key("client_id")).await {
                options.insert("client_id".into(), id);
                if let Some(secret) = read_setting(pool, &key("client_secret")).await {
                    options.insert("client_secret".into(), secret);
                }
            }
            if let (Some(t), false) = (read_setting(pool, &key("tenant")).await, options.contains_key("ms_tenant")) {
                options.insert("ms_tenant".into(), t);
            }
        }
        if let Some(cred) = profile.credential_id.clone() {
            // Persist refresh tokens the service rotates (OneDrive).
            secrets.master_password().await?;
            install_rotation_hook(cred);
            options.insert("oauth_profile_id".into(), profile.id.clone());
        }
    }

    let config = ConnectionConfig {
        protocol: profile.protocol,
        host: profile.host.clone(),
        port: profile.port,
        username: profile.username.clone(),
        credential_id: password,
        options,
    };
    let mut provider = ProviderRegistry::create(profile.protocol)?;
    provider
        .connect(&config)
        .await
        .with_context(|| format!("Connecting to '{}'", profile.name))?;
    Ok(provider)
}

fn install_rotation_hook(credential_id: String) {
    oauth::set_rotation_hook(Arc::new(move |_profile_id: String, token: String| {
        let value = match MASTER.get().cloned().flatten() {
            Some(master) => match crypto::encrypt(&token, &master) {
                Ok(v) => v,
                Err(_) => return,
            },
            None => token,
        };
        if let Err(e) = credentials::store_credential(&credential_id, &value) {
            tracing::warn!("Could not save the renewed sign-in token: {}", e);
        }
    }));
}
