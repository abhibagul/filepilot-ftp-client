//! FilePilot CLI: scriptable transfers with the profiles saved in the
//! FilePilot app (same database, same OS keychain entries, same known-hosts
//! file).
//!
//! Profiles are referred to by name (case-insensitive) or id. When the app
//! has a master password, it is read from `FILEPILOT_MASTER_PASSWORD` or
//! asked for interactively.
//!
//! `filepilot-cli mcp` runs the MCP server for AI agents instead (see
//! `filepilot_core::mcp`).

use anyhow::{anyhow, Context, Result};
use clap::{Parser, Subcommand};
use filepilot_core::provider::local::LocalProvider;
use filepilot_core::provider::{EntryType, TransferProvider};
use filepilot_core::saved::{self, Secrets};
use filepilot_core::transfer::{TransferEngine, TransferProgress, TransferStatus};
use sqlx::SqlitePool;
use std::io::Write;
use std::path::Path;
use tokio::sync::mpsc;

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
    /// Run the MCP server for AI agents on stdin/stdout (what agents may do
    /// is set in the app under Settings → AI agents)
    Mcp,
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
    if let Commands::Mcp = cli.command {
        return filepilot_core::mcp::serve().await;
    }
    let pool = saved::open_app_db().await?;
    let ask: saved::AskMaster = Box::new(|| {
        rpassword::prompt_password("FilePilot master password: ")
            .context("Reading the master password (or set FILEPILOT_MASTER_PASSWORD)")
    });
    let secrets = Secrets::new(pool.clone(), Some(ask));

    match cli.command {
        Commands::Mcp => unreachable!(),
        Commands::Profiles => {
            let profiles = saved::list_profiles(&pool).await?;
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

// ── Profiles ───────────────────────────────────────────────────────────

/// Connect to a saved profile, the same way the app does.
async fn connect(pool: &SqlitePool, secrets: &Secrets, name: &str) -> Result<Box<dyn TransferProvider>> {
    let profile = saved::find_profile(pool, name)
        .await
        .map_err(|e| anyhow!("{} (see `filepilot-cli profiles`)", e))?;
    saved::connect(pool, secrets, &profile).await
}
