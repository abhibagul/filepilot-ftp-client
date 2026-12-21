//! Object storage and WebDAV backends, built on Apache OpenDAL.
//!
//! One provider type handles every HTTP-based storage service FilePilot
//! supports:
//!
//! | Protocol      | Service                                                      |
//! |---------------|--------------------------------------------------------------|
//! | `S3`          | Amazon S3 and S3-compatible stores (Cloudflare R2, Backblaze |
//! |               | B2, Wasabi, DigitalOcean Spaces, MinIO, Aliyun OSS in S3     |
//! |               | mode, Tencent COS, IDrive e2, Scaleway, Linode, Storj, …)    |
//! | `Oss`         | Alibaba Cloud (Aliyun) OSS, native OSS signature             |
//! | `Cos`         | Tencent Cloud COS, native API                                |
//! | `Obs`         | Huawei Cloud OBS, native API                                 |
//! | `Gcs`         | Google Cloud Storage, JSON API + service account             |
//! | `AzureBlob`   | Azure Blob Storage (shared key, SAS token or Azurite)        |
//! | `WebDav`      | Any WebDAV server (Nextcloud, ownCloud, SharePoint, …)       |
//! | `GoogleDrive` | Google Drive (OAuth sign-in)                                 |
//! | `Dropbox`     | Dropbox (OAuth sign-in)                                      |
//! | `OneDrive`    | Microsoft OneDrive, personal and business (OAuth sign-in)    |
//!
//! Connection fields are mapped as follows: `host` is the bucket (container
//! for Azure, endpoint URL for WebDAV), `username` is the access key id
//! (account name for Azure), and the password is the secret key. For the
//! OAuth drives the password is the refresh token obtained by signing in
//! (or an access token when `oauth_token_type` is `access`). Everything else
//! comes from `options`.

use async_trait::async_trait;
use opendal::layers::{RetryLayer, TimeoutLayer};
use opendal::services;
use opendal::{EntryMode, ErrorKind as OdErrorKind, Operator};
use std::sync::{Arc, RwLock};
use std::time::Duration;
use tokio_util::compat::FuturesAsyncReadCompatExt;
use tokio_util::compat::FuturesAsyncWriteCompatExt;
use tracing::info;

use super::drive_upload;
use super::oauth::{OAuthClient, OAuthService, OAuthSession};
use super::{
    ConnectionConfig, EntryType, Protocol, ProviderCapabilities, ProviderError, ReadStream,
    RemoteEntry, TransferProvider, WriteStream,
};

/// Default multipart part size. 8 MiB keeps memory bounded while allowing
/// objects up to ~78 GiB with S3's 10 000 part limit; it is raised
/// automatically for bigger files.
const DEFAULT_PART_SIZE: usize = 8 * 1024 * 1024;
/// S3 allows at most 10 000 parts per multipart upload.
const MAX_PARTS: u64 = 10_000;

/// Largest file uploaded with a single request when the size is unknown.
const DRIVE_UNKNOWN_SIZE_LIMIT: usize = 64 * 1024 * 1024;

/// A cloud storage provider backed by Apache OpenDAL.
pub struct CloudProvider {
    protocol: Protocol,
    /// The operator and the OAuth token generation it was built with.
    operator: RwLock<Option<(Operator, u64)>>,
    /// Token source for the OAuth drives.
    oauth: Option<Arc<OAuthSession>>,
    /// Root folder for the OAuth drives (`/` or `/Some/Folder/`).
    drive_root: String,
    /// Number of multipart parts uploaded in parallel.
    upload_concurrency: usize,
    /// Display name, e.g. "Alibaba Cloud OSS" or "Cloudflare R2".
    display_name: String,
    /// The proxy every request of this connection goes through (e.g. Tor).
    proxy: Option<String>,
}

impl CloudProvider {
    pub fn new(protocol: Protocol) -> Self {
        Self {
            protocol,
            operator: RwLock::new(None),
            oauth: None,
            drive_root: "/".to_string(),
            upload_concurrency: 4,
            display_name: default_name(protocol).to_string(),
            proxy: None,
        }
    }

    /// The current operator. For OAuth drives the access token is renewed
    /// shortly before it expires, and the operator rebuilt around it.
    async fn op(&self) -> Result<Operator, ProviderError> {
        let current = self
            .operator
            .read()
            .map_err(|_| ProviderError::Other("Connection state poisoned".into()))?
            .clone();
        let Some((op, generation)) = current else {
            return Err(ProviderError::NotConnected);
        };
        let Some(session) = &self.oauth else {
            return Ok(op);
        };
        let (token, latest) = session.token().await.map_err(ProviderError::AuthenticationFailed)?;
        if latest == generation {
            return Ok(op);
        }
        let op = build_drive_operator(self.protocol, &token, &self.drive_root, self.proxy.as_deref())?;
        if let Ok(mut guard) = self.operator.write() {
            *guard = Some((op.clone(), latest));
        }
        Ok(op)
    }

    fn full_capability(&self) -> Option<opendal::Capability> {
        self.operator
            .read()
            .ok()
            .and_then(|g| g.as_ref().map(|(op, _)| op.info().full_capability()))
    }

    /// True for flat object stores where "directories" are only key prefixes.
    fn is_object_store(&self) -> bool {
        matches!(
            self.protocol,
            Protocol::S3 | Protocol::Oss | Protocol::Cos | Protocol::Obs | Protocol::Gcs | Protocol::AzureBlob
        )
    }

    /// Absolute path inside the drive (root folder included), `/`-separated.
    fn drive_path(&self, path: &str) -> String {
        let normalized = normalize_path(path);
        format!("{}{}", self.drive_root, normalized.trim_end_matches('/'))
    }

    /// Resolve whether `path` is a file, a directory (marker object or
    /// implicit prefix), or missing.
    async fn probe(&self, path: &str) -> Result<RemoteEntry, ProviderError> {
        let op = self.op().await?;
        let normalized = normalize_path(path);
        let trimmed = normalized.trim_end_matches('/').to_string();

        if trimmed.is_empty() {
            return Ok(dir_entry("", "/"));
        }

        let name = trimmed.rsplit('/').next().unwrap_or(&trimmed).to_string();

        // 1. Plain stat (a file, or a directory on WebDAV).
        if !normalized.ends_with('/') {
            match op.stat(&trimmed).await {
                Ok(meta) => {
                    return Ok(if meta.is_dir() {
                        dir_entry(&name, &format!("{}/", trimmed))
                    } else {
                        file_entry(&name, &trimmed, &meta)
                    })
                }
                Err(e) if e.kind() == OdErrorKind::NotFound => {}
                Err(e) if e.kind() == OdErrorKind::PermissionDenied => return Err(map_err(e, path)),
                Err(_) => {}
            }
        }

        // 2. Explicit directory marker object ("dir/").
        let dir_path = format!("{}/", trimmed);
        if let Ok(meta) = op.stat(&dir_path).await {
            if meta.is_dir() {
                return Ok(dir_entry(&name, &dir_path));
            }
        }

        // 3. Implicit prefix: any object below it means the "directory" exists.
        if self.is_object_store() {
            if let Ok(entries) = op.list_with(&dir_path).limit(1).await {
                if !entries.is_empty() {
                    return Ok(dir_entry(&name, &dir_path));
                }
            }
        }

        Err(ProviderError::NotFound(path.to_string()))
    }

    /// Copy one object or a whole prefix server-side.
    async fn copy_any(&self, from: &str, to: &str) -> Result<(), ProviderError> {
        let op = self.op().await?;
        if !op.info().full_capability().copy {
            return Err(ProviderError::Unsupported(format!(
                "{} has no server-side copy",
                self.display_name
            )));
        }
        let entry = self.probe(from).await?;
        if entry.entry_type != EntryType::Directory {
            let src = normalize_path(from);
            let dst = normalize_path(to).trim_end_matches('/').to_string();
            return op.copy(src.trim_end_matches('/'), &dst).await.map_err(|e| map_err(e, from));
        }

        let src_prefix = format!("{}/", normalize_path(from).trim_end_matches('/'));
        let dst_prefix = format!("{}/", normalize_path(to).trim_end_matches('/'));
        if dst_prefix.starts_with(&src_prefix) {
            return Err(ProviderError::Other(
                "Cannot copy a folder into itself".to_string(),
            ));
        }

        let _ = op.create_dir(&dst_prefix).await;
        let entries = op
            .list_with(&src_prefix)
            .recursive(true)
            .await
            .map_err(|e| map_err(e, from))?;
        for entry in entries {
            let src_path = entry.path();
            let Some(suffix) = src_path.strip_prefix(&src_prefix) else {
                continue;
            };
            if suffix.is_empty() {
                continue;
            }
            let dst_path = format!("{}{}", dst_prefix, suffix);
            if src_path.ends_with('/') || entry.metadata().mode() == EntryMode::DIR {
                let _ = op.create_dir(&dst_path).await;
            } else {
                op.copy(src_path, &dst_path).await.map_err(|e| map_err(e, src_path))?;
            }
        }
        Ok(())
    }
}

fn default_name(protocol: Protocol) -> &'static str {
    match protocol {
        Protocol::S3 => "Amazon S3",
        Protocol::Oss => "Alibaba Cloud OSS",
        Protocol::Cos => "Tencent COS",
        Protocol::Obs => "Huawei OBS",
        Protocol::Gcs => "Google Cloud Storage",
        Protocol::AzureBlob => "Azure Blob Storage",
        Protocol::WebDav => "WebDAV",
        Protocol::GoogleDrive => "Google Drive",
        Protocol::Dropbox => "Dropbox",
        Protocol::OneDrive => "OneDrive",
        _ => "Cloud Storage",
    }
}

/// OpenDAL operator for an OAuth drive, authenticated with `access_token`.
fn build_drive_operator(protocol: Protocol, access_token: &str, root: &str, proxy: Option<&str>) -> Result<Operator, ProviderError> {
    let cfg_err = |what: &str, e: opendal::Error| {
        ProviderError::ConnectionFailed(format!("{} configuration: {}", what, e))
    };
    let hc = opendal_client(proxy)?;
    let op = match protocol {
        Protocol::GoogleDrive => {
            let mut b = services::Gdrive::default().root(root).access_token(access_token);
            if let Some(c) = hc {
                b = b.http_client(c);
            }
            Operator::new(b).map_err(|e| cfg_err("Google Drive", e))?.finish()
        }
        Protocol::Dropbox => {
            let mut b = services::Dropbox::default().root(root).access_token(access_token);
            if let Some(c) = hc {
                b = b.http_client(c);
            }
            Operator::new(b).map_err(|e| cfg_err("Dropbox", e))?.finish()
        }
        Protocol::OneDrive => {
            let mut b = services::Onedrive::default().root(root).access_token(access_token);
            if let Some(c) = hc {
                b = b.http_client(c);
            }
            Operator::new(b).map_err(|e| cfg_err("OneDrive", e))?.finish()
        }
        other => {
            return Err(ProviderError::Unsupported(format!("{} is not an OAuth drive", other)));
        }
    };
    Ok(with_layers(op))
}

fn with_layers(op: Operator) -> Operator {
    op.layer(
        TimeoutLayer::new()
            .with_timeout(Duration::from_secs(60))
            .with_io_timeout(Duration::from_secs(120)),
    )
    .layer(RetryLayer::new().with_max_times(4).with_jitter())
}

/// Token source for an OAuth drive connection.
async fn drive_session(config: &ConnectionConfig, protocol: Protocol, proxy: Option<String>) -> Result<OAuthSession, ProviderError> {
    let service = OAuthService::from_protocol(protocol)
        .ok_or_else(|| ProviderError::Unsupported(format!("{} is not an OAuth drive", protocol)))?;
    let token = secret(config).ok_or_else(|| {
        ProviderError::AuthenticationFailed(format!(
            "Not signed in to {}. Edit the connection and click \"Sign in with {}\".",
            service.label(),
            service.label()
        ))
    })?;
    if opt(config, "oauth_token_type") == Some("access") {
        return Ok(OAuthSession::from_access_token(service, token).with_proxy(proxy));
    }
    let client_id = opt(config, "client_id")
        .or(service.builtin_client_id())
        .ok_or_else(|| {
            ProviderError::AuthenticationFailed(format!(
                "No OAuth client ID is configured for {}. Enter one under the connection's Advanced options and sign in again.",
                service.label()
            ))
        })?;
    // Only use the built-in secret together with the built-in client ID.
    let client_secret = opt(config, "client_secret").or_else(|| {
        if opt(config, "client_id").is_none() {
            service.builtin_client_secret()
        } else {
            None
        }
    });
    let client = OAuthClient::new(client_id, client_secret, opt(config, "ms_tenant"));
    OAuthSession::from_refresh_token(
        service,
        client,
        token,
        opt(config, "oauth_profile_id").map(|s| s.to_string()),
        proxy,
    )
    .await
    .map_err(ProviderError::AuthenticationFailed)
}

/// Read a non-empty, trimmed option.
fn opt<'a>(config: &'a ConnectionConfig, key: &str) -> Option<&'a str> {
    config
        .options
        .get(key)
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
}

fn opt_bool(config: &ConnectionConfig, key: &str) -> bool {
    matches!(opt(config, key), Some("true") | Some("1") | Some("yes"))
}

fn secret(config: &ConnectionConfig) -> Option<&str> {
    config
        .credential_id
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
}

fn access_key(config: &ConnectionConfig) -> Option<&str> {
    config
        .username
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .or_else(|| opt(config, "access_key_id"))
}

/// The bucket comes from `host`; accept `s3://bucket/` style input too.
fn bucket_name(config: &ConnectionConfig) -> Result<String, ProviderError> {
    let raw = opt(config, "bucket").unwrap_or(config.host.trim());
    let cleaned = raw
        .trim_start_matches("s3://")
        .trim_start_matches("oss://")
        .trim_start_matches("cos://")
        .trim_start_matches("obs://")
        .trim_start_matches("gs://")
        .trim_matches('/');
    if cleaned.is_empty() {
        return Err(ProviderError::ConnectionFailed(
            "A bucket name is required".to_string(),
        ));
    }
    if cleaned.contains('/') || cleaned.contains(' ') {
        return Err(ProviderError::ConnectionFailed(format!(
            "'{}' is not a valid bucket name (use the bucket name only, and put a sub-folder in 'Root prefix')",
            cleaned
        )));
    }
    Ok(cleaned.to_string())
}

/// Prefix `https://` when the user typed a bare host name.
fn with_scheme(endpoint: &str) -> String {
    let e = endpoint.trim().trim_end_matches('/');
    if e.starts_with("http://") || e.starts_with("https://") {
        e.to_string()
    } else {
        format!("https://{}", e)
    }
}

/// Aliyun OSS endpoint for a region id such as `cn-hangzhou` (or `oss-cn-hangzhou`).
pub fn oss_endpoint(region: &str, network: &str) -> String {
    let region = region.trim().trim_start_matches("oss-");
    match network {
        "accelerate" => "https://oss-accelerate.aliyuncs.com".to_string(),
        "accelerate-overseas" => "https://oss-accelerate-overseas.aliyuncs.com".to_string(),
        "internal" => format!("https://oss-{}-internal.aliyuncs.com", region),
        _ => format!("https://oss-{}.aliyuncs.com", region),
    }
}

fn root_prefix(config: &ConnectionConfig) -> String {
    match opt(config, "root") {
        Some(r) => format!("/{}/", r.trim_matches('/')),
        None => "/".to_string(),
    }
}

/// The proxy a connection's requests go through, as an HTTP proxy address.
fn proxy_of(config: &ConnectionConfig) -> Option<String> {
    super::proxy::ProxyConfig::from_options(&config.options).map(|p| p.url())
}

/// opendal's HTTP client through `proxy` (None: its own, direct).
fn opendal_client(proxy: Option<&str>) -> Result<Option<opendal::raw::HttpClient>, ProviderError> {
    let Some(url) = proxy else { return Ok(None) };
    let p = reqwest::Proxy::all(url).map_err(|e| ProviderError::ConnectionFailed(format!("Proxy: {}", e)))?;
    let client = reqwest::Client::builder().proxy(p).build().map_err(|e| ProviderError::ConnectionFailed(format!("Proxy: {}", e)))?;
    Ok(Some(opendal::raw::HttpClient::with(client)))
}

/// The bucket's region, asked of S3 through the proxy (the HEAD answer names it).
async fn detect_region_via(proxy: &str, endpoint: &str, bucket: &str) -> Option<String> {
    let client = super::proxy::http_client(Some(proxy), std::time::Duration::from_secs(20), std::time::Duration::from_secs(30));
    let url = format!("{}/{}", endpoint.trim_end_matches('/'), bucket);
    let resp = client.head(&url).send().await.ok()?;
    resp.headers().get("x-amz-bucket-region").and_then(|v| v.to_str().ok()).map(str::to_string)
}

async fn build_operator(config: &ConnectionConfig, protocol: Protocol) -> Result<Operator, ProviderError> {
    let cfg_err = |what: &str, e: opendal::Error| {
        ProviderError::ConnectionFailed(format!("{} configuration: {}", what, e))
    };
    let root = root_prefix(config);
    let proxy = proxy_of(config);
    let hc = opendal_client(proxy.as_deref())?;

    let op = match protocol {
        Protocol::S3 => {
            let bucket = bucket_name(config)?;
            let mut b = services::S3::default()
                .bucket(&bucket)
                .root(&root)
                // A desktop client must only use the credentials the user typed:
                // never silently pick up ~/.aws or env vars, and never probe the
                // EC2 metadata service (that alone can stall a connect for seconds).
                .disable_config_load()
                .disable_ec2_metadata();

            let endpoint = opt(config, "endpoint").map(with_scheme);
            if let Some(ep) = &endpoint {
                b = b.endpoint(ep);
            }

            let region = match opt(config, "region") {
                Some(r) => r.to_string(),
                None => {
                    let probe_ep = endpoint.clone().unwrap_or_else(|| "https://s3.amazonaws.com".to_string());
                    let found = match &proxy {
                        Some(p) => detect_region_via(p, &probe_ep, &bucket).await,
                        None => services::S3::detect_region(&probe_ep, &bucket).await,
                    };
                    match found {
                        Some(r) => {
                            info!("Auto-detected S3 region '{}' for bucket {}", r, bucket);
                            r
                        }
                        None => "us-east-1".to_string(),
                    }
                }
            };
            b = b.region(&region);

            if opt(config, "addressing_style") == Some("virtual") {
                b = b.enable_virtual_host_style();
            }

            match (access_key(config), secret(config)) {
                (Some(ak), Some(sk)) => {
                    b = b.access_key_id(ak).secret_access_key(sk);
                    if let Some(token) = opt(config, "session_token") {
                        b = b.session_token(token);
                    }
                }
                _ => {
                    b = b.allow_anonymous();
                }
            }

            if let Some(class) = opt(config, "storage_class") {
                b = b.default_storage_class(class);
            }
            match opt(config, "sse") {
                Some("AES256") => b = b.server_side_encryption_with_s3_key(),
                Some("aws:kms") => {
                    b = match opt(config, "sse_kms_key_id") {
                        Some(key) => b.server_side_encryption_with_customer_managed_kms_key(key),
                        None => b.server_side_encryption_with_aws_managed_kms_key(),
                    }
                }
                _ => {}
            }
            // Some S3-compatible stores (older MinIO, Ceph, Aliyun in S3 mode)
            // reject the batch DeleteObjects call or its checksum header.
            if opt_bool(config, "disable_batch_delete") {
                b = b.batch_max_operations(1);
            }
            {
                if let Some(c) = hc.clone() {
                    b = b.http_client(c);
                }
                Operator::new(b).map_err(|e| cfg_err("S3", e))?.finish()
            }
        }
        Protocol::Oss => {
            let bucket = bucket_name(config)?;
            let network = opt(config, "oss_network").unwrap_or("public");
            let endpoint = match opt(config, "endpoint") {
                Some(ep) => with_scheme(ep),
                None => {
                    let region = opt(config, "region").ok_or_else(|| {
                        ProviderError::ConnectionFailed(
                            "Alibaba Cloud OSS needs a region (e.g. cn-hangzhou) or an endpoint".to_string(),
                        )
                    })?;
                    oss_endpoint(region, network)
                }
            };
            let mut b = services::Oss::default()
                .bucket(&bucket)
                .root(&root)
                .endpoint(&endpoint);
            // Pre-signed links must be reachable from the internet even when
            // transfers use the internal (VPC) endpoint.
            if network == "internal" {
                if let Some(region) = opt(config, "region") {
                    b = b.presign_endpoint(&oss_endpoint(region, "public"));
                }
            }
            match (access_key(config), secret(config)) {
                (Some(ak), Some(sk)) => b = b.access_key_id(ak).access_key_secret(sk),
                _ => b = b.allow_anonymous(),
            }
            match opt(config, "sse") {
                Some("AES256") => b = b.server_side_encryption("AES256"),
                Some("KMS") | Some("aws:kms") => {
                    b = b.server_side_encryption("KMS");
                    if let Some(key) = opt(config, "sse_kms_key_id") {
                        b = b.server_side_encryption_key_id(key);
                    }
                }
                _ => {}
            }
            {
                if let Some(c) = hc.clone() {
                    b = b.http_client(c);
                }
                Operator::new(b).map_err(|e| cfg_err("OSS", e))?.finish()
            }
        }
        Protocol::Cos => {
            let bucket = bucket_name(config)?;
            let endpoint = match opt(config, "endpoint") {
                Some(ep) => with_scheme(ep),
                None => {
                    let region = opt(config, "region").ok_or_else(|| {
                        ProviderError::ConnectionFailed(
                            "Tencent COS needs a region (e.g. ap-guangzhou) or an endpoint".to_string(),
                        )
                    })?;
                    format!("https://cos.{}.myqcloud.com", region)
                }
            };
            let mut b = services::Cos::default()
                .bucket(&bucket)
                .root(&root)
                .endpoint(&endpoint)
                .disable_config_load();
            if let (Some(ak), Some(sk)) = (access_key(config), secret(config)) {
                b = b.secret_id(ak).secret_key(sk);
            }
            {
                if let Some(c) = hc.clone() {
                    b = b.http_client(c);
                }
                Operator::new(b).map_err(|e| cfg_err("COS", e))?.finish()
            }
        }
        Protocol::Obs => {
            let bucket = bucket_name(config)?;
            let endpoint = match opt(config, "endpoint") {
                Some(ep) => with_scheme(ep),
                None => {
                    let region = opt(config, "region").ok_or_else(|| {
                        ProviderError::ConnectionFailed(
                            "Huawei OBS needs a region (e.g. cn-north-4) or an endpoint".to_string(),
                        )
                    })?;
                    format!("https://obs.{}.myhuaweicloud.com", region)
                }
            };
            let mut b = services::Obs::default()
                .bucket(&bucket)
                .root(&root)
                .endpoint(&endpoint);
            if let (Some(ak), Some(sk)) = (access_key(config), secret(config)) {
                b = b.access_key_id(ak).secret_access_key(sk);
            }
            {
                if let Some(c) = hc.clone() {
                    b = b.http_client(c);
                }
                Operator::new(b).map_err(|e| cfg_err("OBS", e))?.finish()
            }
        }
        Protocol::Gcs => {
            let bucket = bucket_name(config)?;
            let mut b = services::Gcs::default()
                .bucket(&bucket)
                .root(&root)
                .disable_config_load()
                .disable_vm_metadata();
            if let Some(ep) = opt(config, "endpoint") {
                b = b.endpoint(&with_scheme(ep));
            }
            if let Some(path) = opt(config, "credential_path") {
                b = b.credential_path(path);
            } else if let Some(json) = secret(config) {
                // OpenDAL expects the service-account JSON base64 encoded;
                // accept both raw JSON (what users paste) and base64.
                use base64::Engine;
                let encoded = if json.trim_start().starts_with('{') {
                    base64::engine::general_purpose::STANDARD.encode(json.as_bytes())
                } else {
                    json.to_string()
                };
                b = b.credential(&encoded);
            } else {
                b = b.allow_anonymous();
            }
            if let Some(class) = opt(config, "storage_class") {
                b = b.default_storage_class(class);
            }
            if let Some(acl) = opt(config, "predefined_acl") {
                b = b.predefined_acl(acl);
            }
            {
                if let Some(c) = hc.clone() {
                    b = b.http_client(c);
                }
                Operator::new(b).map_err(|e| cfg_err("GCS", e))?.finish()
            }
        }
        Protocol::AzureBlob => {
            let container = bucket_name(config)?;
            let account = access_key(config).ok_or_else(|| {
                ProviderError::ConnectionFailed("Azure Blob needs the storage account name".to_string())
            })?;
            let endpoint = opt(config, "endpoint")
                .map(with_scheme)
                .unwrap_or_else(|| format!("https://{}.blob.core.windows.net", account));
            let mut b = services::Azblob::default()
                .container(&container)
                .root(&root)
                .endpoint(&endpoint)
                .account_name(account);
            if let Some(sas) = opt(config, "sas_token") {
                b = b.sas_token(sas.trim_start_matches('?'));
            } else if let Some(key) = secret(config) {
                b = b.account_key(key);
            }
            {
                if let Some(c) = hc.clone() {
                    b = b.http_client(c);
                }
                Operator::new(b).map_err(|e| cfg_err("Azure Blob", e))?.finish()
            }
        }
        Protocol::WebDav => {
            let endpoint = if config.host.starts_with("http://") || config.host.starts_with("https://") {
                config.host.trim_end_matches('/').to_string()
            } else {
                let port = config.effective_port();
                let scheme = if port == 80 || opt_bool(config, "insecure_http") { "http" } else { "https" };
                format!("{}://{}:{}", scheme, config.host.trim(), port)
            };
            let mut b = services::Webdav::default().endpoint(&endpoint);
            if let Some(r) = opt(config, "root") {
                b = b.root(r);
            }
            if let Some(user) = access_key(config) {
                b = b.username(user);
            }
            if let Some(pass) = secret(config) {
                b = b.password(pass);
            }
            if let Some(token) = opt(config, "bearer_token") {
                b = b.token(token);
            }
            {
                if let Some(c) = hc.clone() {
                    b = b.http_client(c);
                }
                Operator::new(b).map_err(|e| cfg_err("WebDAV", e))?.finish()
            }
        }
        other => {
            return Err(ProviderError::Unsupported(format!(
                "Protocol {} is not supported by the cloud provider",
                other
            )))
        }
    };

    Ok(with_layers(op))
}

#[async_trait]
impl TransferProvider for CloudProvider {
    fn name(&self) -> &str {
        &self.display_name
    }

    fn protocol(&self) -> Protocol {
        self.protocol
    }

    fn capabilities(&self) -> ProviderCapabilities {
        let caps = self.full_capability();
        ProviderCapabilities {
            can_resume: true,
            can_append: false,
            can_random_write: false,
            atomic_upload: true,
            can_presign: caps.map(|c| c.presign_read).unwrap_or(false),
            can_rename: true,
            can_chmod: false,
            can_symlink: false,
            can_set_modified: false,
            can_server_side_copy: caps.map(|c| c.copy).unwrap_or(self.is_object_store()),
            max_parallel: match self.protocol {
                // Drive APIs rate-limit aggressively per user.
                Protocol::GoogleDrive | Protocol::Dropbox | Protocol::OneDrive => Some(4),
                _ => None,
            },
        }
    }

    async fn connect(&mut self, config: &ConnectionConfig) -> Result<(), ProviderError> {
        if let Some(label) = opt(config, "provider_label") {
            self.display_name = label.to_string();
        }
        info!("Connecting to {}", self.display_name);

        if let Some(n) = opt(config, "multipart_concurrency").and_then(|v| v.parse::<usize>().ok()) {
            self.upload_concurrency = n.clamp(1, 16);
        }

        let (op, generation, oauth) = if OAuthService::from_protocol(self.protocol).is_some() {
            self.proxy = proxy_of(config);
            let session = Arc::new(drive_session(config, self.protocol, self.proxy.clone()).await?);
            let (token, generation) = session.token().await.map_err(ProviderError::AuthenticationFailed)?;
            self.drive_root = root_prefix(config);
            let op = build_drive_operator(self.protocol, &token, &self.drive_root, self.proxy.as_deref())?;
            (op, generation, Some(session))
        } else {
            (build_operator(config, self.protocol).await?, 0, None)
        };

        // Validate credentials and bucket with a cheap list call.
        op.check().await.map_err(|e| connect_err(e, self.protocol))?;

        self.oauth = oauth;
        *self
            .operator
            .get_mut()
            .map_err(|_| ProviderError::Other("Connection state poisoned".into()))? = Some((op, generation));
        info!("Connected to {}", self.display_name);
        Ok(())
    }

    async fn disconnect(&mut self) -> Result<(), ProviderError> {
        if let Ok(guard) = self.operator.get_mut() {
            *guard = None;
        }
        self.oauth = None;
        Ok(())
    }

    async fn is_connected(&self) -> bool {
        // HTTP storage is stateless: a configured operator *is* a connection.
        self.operator.read().map(|g| g.is_some()).unwrap_or(false)
    }

    async fn list_dir(&self, path: &str) -> Result<Vec<RemoteEntry>, ProviderError> {
        let op = self.op().await?;
        let normalized = normalize_path(path);
        let dir_path = if normalized.is_empty() {
            "/".to_string()
        } else if !normalized.ends_with('/') {
            format!("{}/", normalized)
        } else {
            normalized
        };

        let listed = op.list(&dir_path).await.map_err(|e| map_err(e, path))?;
        let current = dir_path.trim_matches('/');

        let mut entries = Vec::with_capacity(listed.len());
        for entry in listed {
            let entry_path = entry.path().trim_end_matches('/');
            // Skip the directory marker of the listed folder itself.
            if entry_path == current || entry_path.is_empty() {
                continue;
            }
            let name = entry.name().trim_end_matches('/').to_string();
            if name.is_empty() {
                continue;
            }
            let meta = entry.metadata();
            if meta.is_dir() {
                entries.push(dir_entry(&name, entry.path()));
            } else {
                entries.push(file_entry(&name, entry.path(), meta));
            }
        }

        entries.sort_by(|a, b| {
            let rank = |e: &RemoteEntry| if e.entry_type == EntryType::Directory { 0 } else { 1 };
            rank(a)
                .cmp(&rank(b))
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        Ok(entries)
    }

    async fn mkdir(&self, path: &str, _recursive: bool) -> Result<(), ProviderError> {
        let op = self.op().await?;
        let normalized = normalize_path(path);
        let trimmed = normalized.trim_end_matches('/');
        if trimmed.is_empty() {
            return Ok(());
        }
        op.create_dir(&format!("{}/", trimmed))
            .await
            .map_err(|e| map_err(e, path))
    }

    async fn rmdir(&self, path: &str, recursive: bool) -> Result<(), ProviderError> {
        let op = self.op().await?;
        let normalized = normalize_path(path);
        let trimmed = normalized.trim_end_matches('/');
        if trimmed.is_empty() {
            return Err(ProviderError::PermissionDenied(
                "Refusing to delete the bucket root".to_string(),
            ));
        }
        let dir_path = format!("{}/", trimmed);
        if recursive {
            if self.oauth.is_some() {
                // Drives delete a folder together with its contents (into
                // the trash / recycle bin where the service has one).
                return op.delete(&dir_path).await.map_err(|e| map_err(e, path));
            }
            // Deleting only the "dir/" marker would leave every object under
            // the prefix behind; remove the whole prefix.
            op.remove_all(&dir_path).await.map_err(|e| map_err(e, path))?;
            if !self.is_object_store() {
                // WebDAV: make sure the (now empty) collection itself is gone.
                match op.delete(&dir_path).await {
                    Ok(()) => {}
                    Err(e) if e.kind() == OdErrorKind::NotFound => {}
                    Err(e) => return Err(map_err(e, path)),
                }
            }
            Ok(())
        } else {
            let children = op.list_with(&dir_path).limit(2).await.map_err(|e| map_err(e, path))?;
            if children.iter().any(|e| e.path().trim_end_matches('/') != trimmed) {
                return Err(ProviderError::Other(format!("Directory not empty: {}", path)));
            }
            op.delete(&dir_path).await.map_err(|e| map_err(e, path))
        }
    }

    async fn stat(&self, path: &str) -> Result<RemoteEntry, ProviderError> {
        self.probe(path).await
    }

    async fn read_file(&self, path: &str, offset: u64) -> Result<ReadStream, ProviderError> {
        let op = self.op().await?;
        let normalized = normalize_path(path);
        let size = op
            .stat(&normalized)
            .await
            .map_err(|e| map_err(e, path))?
            .content_length();
        if offset > size {
            return Err(ProviderError::Other(format!(
                "Resume offset {} is beyond the end of {} ({} bytes)",
                offset, path, size
            )));
        }
        let reader = op
            .reader_with(&normalized)
            .chunk(DEFAULT_PART_SIZE)
            .concurrent(2)
            .await
            .map_err(|e| map_err(e, path))?;
        let async_reader = reader
            .into_futures_async_read(offset..size)
            .await
            .map_err(|e| map_err(e, path))?;
        Ok(Box::pin(async_reader.compat()))
    }

    async fn write_file(
        &self,
        path: &str,
        offset: u64,
        total_size: Option<u64>,
    ) -> Result<WriteStream, ProviderError> {
        if offset > 0 {
            return Err(ProviderError::Unsupported(
                "Object storage cannot append to an existing object".to_string(),
            ));
        }
        let op = self.op().await?;
        let normalized = normalize_path(path);

        if let Some(session) = &self.oauth {
            // Large files: the service's resumable upload-session API,
            // streamed in chunks.
            if let Some(total) = total_size.filter(|t| *t > drive_upload::SESSION_THRESHOLD) {
                return Ok(drive_upload::spawn_upload(session.clone(), self.drive_path(path), total));
            }
            // Small (or unknown-size) files: OpenDAL's single-request upload,
            // which needs the whole body in one buffer.
            let limit = match total_size {
                Some(total) => (total as usize).max(1),
                None => DRIVE_UNKNOWN_SIZE_LIMIT,
            };
            let writer = op
                .writer_with(&normalized)
                .chunk(limit)
                .await
                .map_err(|e| map_err(e, path))?;
            return Ok(Box::pin(writer.into_futures_async_write().compat_write()));
        }

        // Grow the part size for huge files so we stay under the part limit.
        let mut part_size = DEFAULT_PART_SIZE;
        if let Some(total) = total_size {
            let needed = total.div_ceil(MAX_PARTS - 1) as usize;
            if needed > part_size {
                part_size = needed.next_multiple_of(1024 * 1024);
            }
        }

        let mut builder = op
            .writer_with(&normalized)
            .chunk(part_size)
            .concurrent(self.upload_concurrency);
        if let Some(ct) = guess_content_type(&normalized) {
            builder = builder.content_type(ct);
        }
        let writer = builder.await.map_err(|e| map_err(e, path))?;
        Ok(Box::pin(writer.into_futures_async_write().compat_write()))
    }

    async fn delete_file(&self, path: &str) -> Result<(), ProviderError> {
        let op = self.op().await?;
        let normalized = normalize_path(path);
        op.delete(normalized.trim_end_matches('/'))
            .await
            .map_err(|e| map_err(e, path))
    }

    async fn rename(&self, from: &str, to: &str) -> Result<(), ProviderError> {
        let op = self.op().await?;
        if self.protocol == Protocol::OneDrive {
            let session = self.oauth.as_ref().ok_or(ProviderError::NotConnected)?;
            return drive_upload::onedrive_move(session, &self.drive_path(from), &self.drive_path(to))
                .await
                .map_err(|e| {
                    if e.starts_with("Not found") {
                        ProviderError::NotFound(from.to_string())
                    } else {
                        ProviderError::Protocol(e)
                    }
                });
        }
        if !self.is_object_store() && op.info().full_capability().rename {
            let entry = self.probe(from).await?;
            let (src, dst) = if entry.entry_type == EntryType::Directory {
                (
                    format!("{}/", normalize_path(from).trim_end_matches('/')),
                    format!("{}/", normalize_path(to).trim_end_matches('/')),
                )
            } else {
                (normalize_path(from), normalize_path(to))
            };
            return op.rename(&src, &dst).await.map_err(|e| map_err(e, from));
        }

        // Object stores have no rename: copy server-side, then delete.
        let entry = self.probe(from).await?;
        self.copy_any(from, to).await?;
        if entry.entry_type == EntryType::Directory {
            let prefix = format!("{}/", normalize_path(from).trim_end_matches('/'));
            op.remove_all(&prefix).await.map_err(|e| map_err(e, from))
        } else {
            op.delete(normalize_path(from).trim_end_matches('/'))
                .await
                .map_err(|e| map_err(e, from))
        }
    }

    async fn copy(&self, from: &str, to: &str) -> Result<(), ProviderError> {
        self.copy_any(from, to).await
    }

    async fn presign_url(&self, path: &str, expires_secs: u64) -> Result<String, ProviderError> {
        let op = self.op().await?;
        if !op.info().full_capability().presign_read {
            return Err(ProviderError::Unsupported(format!(
                "{} cannot generate share links with this authentication method",
                self.display_name
            )));
        }
        // S3-style signatures are valid for at most 7 days.
        let expires = Duration::from_secs(expires_secs.clamp(60, 7 * 24 * 3600));
        let normalized = normalize_path(path);
        let req = op
            .presign_read(normalized.trim_end_matches('/'), expires)
            .await
            .map_err(|e| map_err(e, path))?;
        Ok(req.uri().to_string())
    }
}

fn dir_entry(name: &str, path: &str) -> RemoteEntry {
    RemoteEntry {
        name: name.to_string(),
        path: path.to_string(),
        entry_type: EntryType::Directory,
        size: None,
        modified: None,
        permissions: Some("drwxr-xr-x".to_string()),
        owner: None,
        group: None,
    }
}

fn file_entry(name: &str, path: &str, meta: &opendal::Metadata) -> RemoteEntry {
    RemoteEntry {
        name: name.to_string(),
        path: path.to_string(),
        entry_type: EntryType::File,
        size: Some(meta.content_length()),
        modified: meta.last_modified(),
        permissions: Some("-rw-r--r--".to_string()),
        owner: None,
        group: None,
    }
}

/// Map OpenDAL errors to provider errors with an actionable message.
fn map_err(e: opendal::Error, path: &str) -> ProviderError {
    match e.kind() {
        OdErrorKind::NotFound => ProviderError::NotFound(path.to_string()),
        OdErrorKind::PermissionDenied => ProviderError::PermissionDenied(format!(
            "{} (check that these credentials have permission for this path): {}",
            path, e
        )),
        OdErrorKind::AlreadyExists => ProviderError::AlreadyExists(path.to_string()),
        OdErrorKind::Unsupported => ProviderError::Unsupported(e.to_string()),
        OdErrorKind::RateLimited => {
            ProviderError::Protocol(format!("Rate limited by the storage service, retry later: {}", e))
        }
        _ => ProviderError::Protocol(e.to_string()),
    }
}

/// Map connection-time errors, adding hints for the most common mistakes.
fn connect_err(e: opendal::Error, protocol: Protocol) -> ProviderError {
    let msg = e.to_string();
    let lower = msg.to_lowercase();
    if OAuthService::from_protocol(protocol).is_some() {
        let hint = if e.kind() == OdErrorKind::PermissionDenied || lower.contains("401") || lower.contains("unauthorized") {
            "The sign-in is no longer valid or lacks permission. Edit the connection and sign in again."
        } else if e.kind() == OdErrorKind::NotFound {
            "The root folder set for this connection does not exist."
        } else {
            "Could not reach the service. Check your network/proxy."
        };
        return if e.kind() == OdErrorKind::PermissionDenied {
            ProviderError::AuthenticationFailed(format!("{} ({})", hint, msg))
        } else {
            ProviderError::ConnectionFailed(format!("{} ({})", hint, msg))
        };
    }
    let hint = if lower.contains("nosuchbucket") || e.kind() == OdErrorKind::NotFound {
        Some("The bucket does not exist in this region/endpoint.")
    } else if lower.contains("signaturedoesnotmatch") || lower.contains("invalidaccesskeyid") || lower.contains("accessdenied") || e.kind() == OdErrorKind::PermissionDenied {
        Some("The access key or secret is wrong, or the key has no permission to list this bucket.")
    } else if lower.contains("permanentredirect") || lower.contains("authorizationheadermalformed") || lower.contains("incorrect region") {
        Some("The bucket lives in a different region. Leave Region empty to auto-detect it, or set the correct one.")
    } else if protocol == Protocol::S3 && (lower.contains("secondleveldomainforbidden") || lower.contains("virtual")) {
        Some("This endpoint requires virtual-hosted style addressing; enable it in the advanced S3 options.")
    } else if lower.contains("dns") || lower.contains("connect") || lower.contains("timed out") {
        Some("The endpoint could not be reached. Check the endpoint URL and your network/proxy.")
    } else {
        None
    };
    match (e.kind(), hint) {
        (OdErrorKind::PermissionDenied, Some(h)) => ProviderError::AuthenticationFailed(format!("{} ({})", h, msg)),
        (_, Some(h)) => ProviderError::ConnectionFailed(format!("{} ({})", h, msg)),
        (_, None) => ProviderError::ConnectionFailed(msg),
    }
}

/// Content-Type for common extensions, so uploaded files are served correctly
/// (static website hosting, browser previews, pre-signed links).
fn guess_content_type(path: &str) -> Option<&'static str> {
    let ext = path.rsplit('.').next()?.to_ascii_lowercase();
    if ext.len() == path.len() {
        return None;
    }
    Some(match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json",
        "xml" => "application/xml",
        "txt" | "log" | "md" | "csv" | "ini" | "conf" | "yml" | "yaml" | "toml" => "text/plain; charset=utf-8",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "gz" | "tgz" => "application/gzip",
        "tar" => "application/x-tar",
        "7z" => "application/x-7z-compressed",
        "rar" => "application/vnd.rar",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "flac" => "audio/flac",
        "m4a" => "audio/mp4",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "wasm" => "application/wasm",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        _ => return None,
    })
}

/// Normalise a UI path ("/", "./a", "/a/./b/") to an OpenDAL key ("", "a", "a/b/").
fn normalize_path(path: &str) -> String {
    let trimmed = path.trim().replace('\\', "/");
    let mut resolved = String::new();
    for part in trimmed.split('/') {
        if part == "." || part.is_empty() {
            continue;
        }
        if part == ".." {
            if let Some(idx) = resolved.rfind('/') {
                resolved.truncate(idx);
            } else {
                resolved.clear();
            }
            continue;
        }
        if !resolved.is_empty() {
            resolved.push('/');
        }
        resolved.push_str(part);
    }
    // Preserve a trailing slash: it marks a directory key.
    if trimmed.ends_with('/') && !resolved.is_empty() {
        resolved.push('/');
    }
    resolved
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_paths() {
        assert_eq!(normalize_path("/"), "");
        assert_eq!(normalize_path("."), "");
        assert_eq!(normalize_path("./a/b"), "a/b");
        assert_eq!(normalize_path("/a/./b/"), "a/b/");
        assert_eq!(normalize_path("a/b/../c"), "a/c");
        assert_eq!(normalize_path("..\\x"), "x");
    }

    #[test]
    fn builds_oss_endpoints() {
        assert_eq!(oss_endpoint("cn-hangzhou", "public"), "https://oss-cn-hangzhou.aliyuncs.com");
        assert_eq!(oss_endpoint("oss-cn-shanghai", "internal"), "https://oss-cn-shanghai-internal.aliyuncs.com");
        assert_eq!(oss_endpoint("ap-southeast-1", "accelerate"), "https://oss-accelerate.aliyuncs.com");
    }

    #[test]
    fn guesses_content_types() {
        assert_eq!(guess_content_type("site/index.HTML"), Some("text/html; charset=utf-8"));
        assert_eq!(guess_content_type("a/b.png"), Some("image/png"));
        assert_eq!(guess_content_type("README"), None);
    }

    #[test]
    fn validates_bucket_names() {
        let mut cfg = ConnectionConfig {
            protocol: Protocol::S3,
            host: "s3://my-bucket/".into(),
            port: None,
            username: None,
            credential_id: None,
            options: Default::default(),
        };
        assert_eq!(bucket_name(&cfg).unwrap(), "my-bucket");
        cfg.host = "my-bucket/sub".into();
        assert!(bucket_name(&cfg).is_err());
    }
}
