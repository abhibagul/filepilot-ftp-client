//! Connecting to the profiles saved in the FilePilot app from another
//! process (the CLI and the MCP server): same database, same OS keychain
//! entries, same known-hosts file.

use crate::credentials::{self, crypto};
use crate::db::connection_profiles::{self, ConnectionProfile};
use crate::provider::oauth::{self, OAuthService};
use crate::provider::registry::ProviderRegistry;
use crate::provider::{ConnectionConfig, TransferProvider};
use anyhow::{anyhow, bail, Context, Result};
use sqlx::SqlitePool;
use std::sync::{Arc, OnceLock};

/// Must match the app's master-password check value.
pub const VERIFY_PLAINTEXT: &str = "filepilot-master-password-test";

/// Open the app's database. Fails when the app has never been started.
pub async fn open_app_db() -> Result<SqlitePool> {
    let db_path = crate::paths::app_data_dir().join("filepilot.db");
    if !db_path.exists() {
        bail!("No FilePilot data found at {} (start the app once first)", db_path.display());
    }
    crate::db::init_db(&db_path)
        .await
        .map_err(|e| anyhow!("Opening {}: {}", db_path.display(), e))
}

pub async fn list_profiles(pool: &SqlitePool) -> Result<Vec<ConnectionProfile>> {
    connection_profiles::list_profiles(pool).await.map_err(|e| anyhow!("{}", e))
}

/// A profile by id, or by name (case-insensitive) when the name is unique.
pub async fn find_profile(pool: &SqlitePool, wanted: &str) -> Result<ConnectionProfile> {
    let profiles = list_profiles(pool).await?;
    if let Some(p) = profiles.iter().find(|p| p.id == wanted) {
        return Ok(p.clone());
    }
    let wanted = wanted.trim();
    let matches: Vec<&ConnectionProfile> = profiles.iter().filter(|p| p.name.trim().eq_ignore_ascii_case(wanted)).collect();
    match matches.as_slice() {
        [one] => Ok((*one).clone()),
        [] => bail!("No saved connection named '{}'", wanted),
        _ => bail!("Several saved connections are named '{}'; use the connection id instead", wanted),
    }
}

/// How the master password is obtained when the app has one and
/// `FILEPILOT_MASTER_PASSWORD` is not set. `None`: it is not asked for.
pub type AskMaster = Box<dyn Fn() -> Result<String> + Send + Sync>;

/// Another place to get one decrypted secret when the master password is
/// not available here (the open app, for agents).
#[async_trait::async_trait]
pub trait SecretSource: Send + Sync {
    async fn secret(&self, credential_id: &str) -> Result<Option<String>>;
}

/// Reads saved secrets, decrypting them with the master password when the
/// app has one.
pub struct Secrets {
    pool: SqlitePool,
    master: tokio::sync::OnceCell<Option<String>>,
    ask: Option<AskMaster>,
    fallback: Option<Box<dyn SecretSource>>,
}

/// Master password for the token-rotation hook (which runs outside async
/// code). Unset: not known. `Some(None)`: there is no master password.
static MASTER: OnceLock<Option<String>> = OnceLock::new();

impl Secrets {
    pub fn new(pool: SqlitePool, ask: Option<AskMaster>) -> Self {
        Self {
            pool,
            master: tokio::sync::OnceCell::new(),
            ask,
            fallback: None,
        }
    }

    /// Use `source` for encrypted secrets when the master password is not
    /// available here.
    pub fn with_fallback(mut self, source: Box<dyn SecretSource>) -> Self {
        self.fallback = Some(source);
        self
    }

    /// Whether the app protects saved passwords with a master password.
    pub async fn has_master_password(&self) -> bool {
        self.verify_value().await.ok().flatten().is_some()
    }

    async fn verify_value(&self) -> Result<Option<String>> {
        let row: Option<(String,)> = sqlx::query_as("SELECT value FROM app_settings WHERE key = 'master_password_verify'")
            .fetch_optional(&self.pool)
            .await?;
        Ok(row.map(|r| r.0))
    }

    pub async fn master_password(&self) -> Result<Option<String>> {
        self.master
            .get_or_try_init(|| async {
                let Some(verify) = self.verify_value().await? else {
                    let _ = MASTER.set(None);
                    return Ok(None);
                };
                let password = match std::env::var("FILEPILOT_MASTER_PASSWORD") {
                    Ok(p) if !p.is_empty() => p,
                    _ => match &self.ask {
                        Some(ask) => ask()?,
                        None => bail!(
                            "Saved passwords are protected by FilePilot's master password, which is not available here \
                             (set FILEPILOT_MASTER_PASSWORD for this program)"
                        ),
                    },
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
    pub async fn read(&self, id: &str) -> Result<Option<String>> {
        let Ok(raw) = credentials::get_credential(id) else { return Ok(None) };
        if !crypto::looks_encrypted(&raw) {
            return Ok(Some(raw));
        }
        let master = match (self.master_password().await, &self.fallback) {
            (Ok(m), _) => m,
            (Err(_), Some(source)) => return source.secret(id).await,
            (Err(e), None) => return Err(e),
        };
        let Some(master) = master else {
            return Ok(Some(raw));
        };
        crypto::decrypt(&raw, &master)
            .map(Some)
            .map_err(|e| anyhow!("Decrypting a saved secret failed: {}", e))
    }
}

pub async fn read_setting(pool: &SqlitePool, key: &str) -> Option<String> {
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
pub async fn connect(pool: &SqlitePool, secrets: &Secrets, profile: &ConnectionProfile) -> Result<Box<dyn TransferProvider>> {
    connect_with(pool, secrets, profile, true).await
}

/// Like [`connect`], for use inside the app: the app already has a hook that
/// saves renewed sign-in tokens, so `own_token_hook` is false there.
pub async fn connect_with(
    pool: &SqlitePool,
    secrets: &Secrets,
    profile: &ConnectionProfile,
    own_token_hook: bool,
) -> Result<Box<dyn TransferProvider>> {
    let password = match profile.credential_id.as_deref().filter(|c| !c.is_empty()) {
        Some(id) => Some(secrets.read(id).await?.ok_or_else(|| {
            anyhow!(
                "The saved password of '{}' is missing from the system keychain; edit the connection in the FilePilot app",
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
        if !own_token_hook {
            options.insert("oauth_profile_id".into(), profile.id.clone());
        } else if let Some(cred) = profile.credential_id.clone() {
            // Persist refresh tokens the service rotates (OneDrive), encrypted
            // like the rest. Without the master password here they are not
            // saved; the earlier token stays usable.
            if secrets.master_password().await.is_ok() {
                install_rotation_hook(cred);
                options.insert("oauth_profile_id".into(), profile.id.clone());
            } else {
                tracing::warn!("Renewed sign-in tokens of '{}' will not be saved (master password not available)", profile.name);
            }
        }
    }

    // Through a plugin's route (Tor) when it carries this connection.
    let route = crate::routes::apply_saved(pool, Some(&profile.id), profile.protocol, &mut options)
        .await
        .map_err(|e| anyhow!(e))?;
    let route_options = options.clone();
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
        .map_err(|e| anyhow!(crate::routes::explain(route.as_deref(), &route_options, e.to_string())))
        .with_context(|| format!("Connecting to '{}'", profile.name))?;
    Ok(provider)
}

fn install_rotation_hook(credential_id: String) {
    oauth::set_rotation_hook(Arc::new(move |_profile_id: String, token: String| {
        let value = match MASTER.get() {
            Some(Some(master)) => match crypto::encrypt(&token, master) {
                Ok(v) => v,
                Err(_) => return,
            },
            Some(None) => token,
            // Never store it in plain form when it may need encrypting.
            None => return,
        };
        if let Err(e) = credentials::store_credential(&credential_id, &value) {
            tracing::warn!("Could not save the renewed sign-in token: {}", e);
        }
    }));
}
