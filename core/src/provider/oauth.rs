//! OAuth 2.0 for Google Drive, Dropbox and OneDrive.
//!
//! Sign-in uses the authorization-code flow with PKCE and a loopback
//! redirect (RFC 8252, "OAuth 2.0 for Native Apps"): FilePilot listens on
//! `127.0.0.1`/`localhost`, opens the provider's consent page in the user's
//! browser, receives the redirect with the authorization code and exchanges
//! it for tokens. Only the long-lived *refresh token* is stored (in the OS
//! keychain); short-lived access tokens are fetched on demand by
//! [`OAuthSession`] and renewed shortly before they expire.
//!
//! Each service needs an OAuth app ("client ID") registered by whoever
//! distributes FilePilot:
//!
//! * Google Cloud Console → APIs & Services → Credentials → OAuth client ID,
//!   type **Desktop app**, with the Google Drive API enabled.
//! * Dropbox App Console → Create app (scoped access, Full Dropbox), with
//!   `http://localhost:53682/` added as a redirect URI and the
//!   `files.content.read/write` + `files.metadata.read/write` +
//!   `account_info.read` permissions.
//! * Microsoft Entra admin center → App registrations → New registration,
//!   "Accounts in any organizational directory and personal Microsoft
//!   accounts", platform **Mobile and desktop applications** with redirect
//!   URI `http://localhost`, and "Allow public client flows" enabled.
//!
//! Client IDs can be compiled in (`FILEPILOT_GDRIVE_CLIENT_ID`,
//! `FILEPILOT_GDRIVE_CLIENT_SECRET`, `FILEPILOT_DROPBOX_CLIENT_ID`,
//! `FILEPILOT_ONEDRIVE_CLIENT_ID` environment variables at build time), set
//! once in the app settings, or given per connection.

use base64::Engine;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::Protocol;

/// A consumer cloud drive reachable through OAuth.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OAuthService {
    GoogleDrive,
    Dropbox,
    OneDrive,
}

impl OAuthService {
    pub fn from_protocol(protocol: Protocol) -> Option<Self> {
        match protocol {
            Protocol::GoogleDrive => Some(Self::GoogleDrive),
            Protocol::Dropbox => Some(Self::Dropbox),
            Protocol::OneDrive => Some(Self::OneDrive),
            _ => None,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::GoogleDrive => "Google Drive",
            Self::Dropbox => "Dropbox",
            Self::OneDrive => "OneDrive",
        }
    }

    /// Key used for app settings, e.g. `oauth_googledrive_client_id`.
    pub fn key(self) -> &'static str {
        match self {
            Self::GoogleDrive => "googledrive",
            Self::Dropbox => "dropbox",
            Self::OneDrive => "onedrive",
        }
    }

    fn auth_url(self, tenant: &str) -> String {
        match self {
            Self::GoogleDrive => "https://accounts.google.com/o/oauth2/v2/auth".to_string(),
            Self::Dropbox => "https://www.dropbox.com/oauth2/authorize".to_string(),
            Self::OneDrive => format!("https://login.microsoftonline.com/{}/oauth2/v2.0/authorize", tenant),
        }
    }

    fn token_url(self, tenant: &str) -> String {
        match self {
            Self::GoogleDrive => "https://oauth2.googleapis.com/token".to_string(),
            Self::Dropbox => "https://api.dropboxapi.com/oauth2/token".to_string(),
            Self::OneDrive => format!("https://login.microsoftonline.com/{}/oauth2/v2.0/token", tenant),
        }
    }

    /// Scope sent with the authorization (and, for Microsoft, refresh) request.
    fn scope(self) -> Option<&'static str> {
        match self {
            Self::GoogleDrive => Some("https://www.googleapis.com/auth/drive"),
            // Dropbox scopes are configured on the app itself.
            Self::Dropbox => None,
            Self::OneDrive => Some("offline_access Files.ReadWrite.All User.Read"),
        }
    }

    /// Dropbox only accepts redirect URIs registered verbatim (port
    /// included), so it uses a fixed port. Google and Microsoft accept any
    /// loopback port.
    fn fixed_port(self) -> Option<u16> {
        match self {
            Self::Dropbox => Some(53682),
            _ => None,
        }
    }

    fn redirect_host(self) -> &'static str {
        match self {
            Self::GoogleDrive => "127.0.0.1",
            Self::Dropbox | Self::OneDrive => "localhost",
        }
    }

    /// Client ID compiled into this build, if any.
    pub fn builtin_client_id(self) -> Option<&'static str> {
        let v = match self {
            Self::GoogleDrive => option_env!("FILEPILOT_GDRIVE_CLIENT_ID"),
            Self::Dropbox => option_env!("FILEPILOT_DROPBOX_CLIENT_ID"),
            Self::OneDrive => option_env!("FILEPILOT_ONEDRIVE_CLIENT_ID"),
        };
        v.filter(|s| !s.trim().is_empty())
    }

    /// Client secret compiled into this build, if any. Google issues a
    /// (non-confidential) secret even for desktop apps and requires it.
    pub fn builtin_client_secret(self) -> Option<&'static str> {
        let v = match self {
            Self::GoogleDrive => option_env!("FILEPILOT_GDRIVE_CLIENT_SECRET"),
            Self::Dropbox => option_env!("FILEPILOT_DROPBOX_CLIENT_SECRET"),
            Self::OneDrive => None,
        };
        v.filter(|s| !s.trim().is_empty())
    }
}

/// The OAuth app used to talk to a service.
#[derive(Debug, Clone)]
pub struct OAuthClient {
    pub client_id: String,
    pub client_secret: Option<String>,
    /// Microsoft tenant (`common`, `organizations`, `consumers` or a tenant id).
    pub tenant: String,
}

impl OAuthClient {
    pub fn new(client_id: &str, client_secret: Option<&str>, tenant: Option<&str>) -> Self {
        Self {
            client_id: client_id.trim().to_string(),
            client_secret: client_secret.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
            tenant: tenant
                .map(|t| t.trim())
                .filter(|t| !t.is_empty())
                .unwrap_or("common")
                .to_string(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct TokenResponse {
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
    #[serde(default)]
    pub expires_in: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct TokenError {
    error: String,
    #[serde(default)]
    error_description: Option<String>,
}

fn http() -> reqwest::Client {
    http_via(None)
}

/// Through `proxy` when the connection goes through one.
fn http_via(proxy: Option<&str>) -> reqwest::Client {
    super::proxy::http_client(proxy, Duration::from_secs(20), Duration::from_secs(60))
}

async fn token_request(
    service: OAuthService,
    client: &OAuthClient,
    mut form: Vec<(&'static str, String)>,
    proxy: Option<&str>,
) -> Result<TokenResponse, String> {
    form.push(("client_id", client.client_id.clone()));
    if let Some(ref secret) = client.client_secret {
        form.push(("client_secret", secret.clone()));
    }
    let resp = http_via(proxy)
        .post(service.token_url(&client.tenant))
        .form(&form)
        .send()
        .await
        .map_err(|e| format!("{} sign-in server unreachable: {}", service.label(), e))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let detail = serde_json::from_str::<TokenError>(&body)
            .map(|e| match e.error_description {
                Some(d) => format!("{} ({})", e.error, d),
                None => e.error,
            })
            .unwrap_or_else(|_| body.chars().take(300).collect());
        if detail.contains("invalid_grant") {
            return Err(format!(
                "{} access was revoked or has expired. Sign in again. [{}]",
                service.label(),
                detail
            ));
        }
        return Err(format!("{} token request failed ({}): {}", service.label(), status, detail));
    }
    serde_json::from_str(&body).map_err(|e| format!("Unexpected token response from {}: {}", service.label(), e))
}

/// Exchange a refresh token for a fresh access token.
pub async fn refresh(service: OAuthService, client: &OAuthClient, refresh_token: &str, proxy: Option<&str>) -> Result<TokenResponse, String> {
    let mut form = vec![
        ("grant_type", "refresh_token".to_string()),
        ("refresh_token", refresh_token.to_string()),
    ];
    if service == OAuthService::OneDrive {
        if let Some(scope) = service.scope() {
            form.push(("scope", scope.to_string()));
        }
    }
    token_request(service, client, form, proxy).await
}

// ── Refresh-token rotation ─────────────────────────────────────────────

/// Called when a service hands out a new refresh token (Microsoft rotates
/// them on every use), with the connection's rotation key and the new
/// token, so the app can persist it.
pub type RotationHook = Arc<dyn Fn(String, String) + Send + Sync>;

static ROTATION_HOOK: OnceLock<RotationHook> = OnceLock::new();

/// Register the callback that persists rotated refresh tokens.
pub fn set_rotation_hook(hook: RotationHook) {
    let _ = ROTATION_HOOK.set(hook);
}

// ── Sessions ───────────────────────────────────────────────────────────

struct TokenState {
    refresh_token: Option<String>,
    access_token: String,
    expires_at: Option<Instant>,
    /// Incremented on every new access token, so users of the token know
    /// when to rebuild clients that embed it.
    generation: u64,
}

/// Holds the tokens of one connection and renews the access token when
/// needed. Cheap to share (`Arc`).
pub struct OAuthSession {
    service: OAuthService,
    /// The proxy its requests go through (token renewals, uploads).
    proxy: Option<String>,
    client: Option<OAuthClient>,
    rotation_key: Option<String>,
    state: tokio::sync::Mutex<TokenState>,
}

/// Renew this long before the access token actually expires.
const REFRESH_MARGIN: Duration = Duration::from_secs(120);

impl OAuthSession {
    /// Start a session from a stored refresh token (fetches the first
    /// access token right away, which also validates the sign-in).
    pub async fn from_refresh_token(
        service: OAuthService,
        client: OAuthClient,
        refresh_token: &str,
        rotation_key: Option<String>,
        proxy: Option<String>,
    ) -> Result<Self, String> {
        let session = Self {
            service,
            proxy,
            client: Some(client),
            rotation_key,
            state: tokio::sync::Mutex::new(TokenState {
                refresh_token: Some(refresh_token.trim().to_string()),
                access_token: String::new(),
                expires_at: Some(Instant::now()),
                generation: 0,
            }),
        };
        session.token().await?;
        Ok(session)
    }

    /// Use a fixed access token (advanced, no renewal).
    pub fn from_access_token(service: OAuthService, access_token: &str) -> Self {
        Self {
            service,
            proxy: None,
            client: None,
            rotation_key: None,
            state: tokio::sync::Mutex::new(TokenState {
                refresh_token: None,
                access_token: access_token.trim().to_string(),
                expires_at: None,
                generation: 1,
            }),
        }
    }

    pub fn service(&self) -> OAuthService {
        self.service
    }

    /// Send its requests through `proxy`.
    pub fn with_proxy(mut self, proxy: Option<String>) -> Self {
        self.proxy = proxy;
        self
    }

    pub fn proxy(&self) -> Option<&str> {
        self.proxy.as_deref()
    }

    /// A valid access token and its generation, renewing it when it is
    /// about to expire.
    pub async fn token(&self) -> Result<(String, u64), String> {
        let mut st = self.state.lock().await;
        let needs_refresh = match st.expires_at {
            Some(at) => Instant::now() + REFRESH_MARGIN >= at,
            None => false,
        };
        if needs_refresh {
            let (Some(client), Some(refresh_token)) = (self.client.as_ref(), st.refresh_token.clone()) else {
                return Err(format!("{} access token expired; sign in again", self.service.label()));
            };
            let resp = refresh(self.service, client, &refresh_token, self.proxy.as_deref()).await?;
            st.access_token = resp.access_token;
            st.expires_at = Some(Instant::now() + Duration::from_secs(resp.expires_in.unwrap_or(3600).max(300)));
            st.generation += 1;
            if let Some(new_refresh) = resp.refresh_token.filter(|t| !t.is_empty() && *t != refresh_token) {
                st.refresh_token = Some(new_refresh.clone());
                if let (Some(hook), Some(key)) = (ROTATION_HOOK.get(), self.rotation_key.clone()) {
                    hook(key, new_refresh);
                }
            }
        }
        Ok((st.access_token.clone(), st.generation))
    }

    /// Force a renewal on the next [`token`](Self::token) call (after a 401).
    pub async fn invalidate(&self) {
        let mut st = self.state.lock().await;
        if st.refresh_token.is_some() {
            st.expires_at = Some(Instant::now());
        }
    }
}

// ── Interactive sign-in ────────────────────────────────────────────────

fn random_url_safe(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    rand::thread_rng().fill_bytes(&mut buf);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(buf)
}

fn pkce_challenge(verifier: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// A sign-in that is waiting for the browser redirect.
pub struct PendingSignIn {
    service: OAuthService,
    client: OAuthClient,
    listener: TcpListener,
    verifier: String,
    state: String,
    redirect_uri: String,
    /// The consent page to open in the browser.
    pub authorize_url: String,
}

/// Result of a completed sign-in.
#[derive(Debug, Clone, Serialize)]
pub struct SignInResult {
    pub refresh_token: String,
    /// E-mail or display name of the signed-in account, when available.
    pub account: Option<String>,
}

/// Prepare a sign-in: bind the loopback listener and build the consent URL.
pub async fn begin_sign_in(service: OAuthService, client: OAuthClient) -> Result<PendingSignIn, String> {
    if client.client_id.is_empty() {
        return Err(format!("No OAuth client ID configured for {}", service.label()));
    }
    let port = service.fixed_port().unwrap_or(0);
    let listener = TcpListener::bind(("127.0.0.1", port)).await.map_err(|e| {
        if port != 0 {
            format!(
                "Port {} is needed for the {} sign-in redirect but is busy ({}). Close the program using it and retry.",
                port,
                service.label(),
                e
            )
        } else {
            format!("Could not open a local port for the sign-in redirect: {}", e)
        }
    })?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect_uri = format!("http://{}:{}/", service.redirect_host(), port);

    let verifier = random_url_safe(48);
    let state = random_url_safe(16);
    let mut params: Vec<(&str, String)> = vec![
        ("client_id", client.client_id.clone()),
        ("response_type", "code".to_string()),
        ("redirect_uri", redirect_uri.clone()),
        ("code_challenge", pkce_challenge(&verifier)),
        ("code_challenge_method", "S256".to_string()),
        ("state", state.clone()),
    ];
    if let Some(scope) = service.scope() {
        params.push(("scope", scope.to_string()));
    }
    match service {
        OAuthService::GoogleDrive => {
            // Without these Google returns no refresh token on repeat sign-ins.
            params.push(("access_type", "offline".to_string()));
            params.push(("prompt", "consent".to_string()));
        }
        OAuthService::Dropbox => params.push(("token_access_type", "offline".to_string())),
        OAuthService::OneDrive => params.push(("prompt", "select_account".to_string())),
    }
    let authorize_url = reqwest::Url::parse_with_params(&service.auth_url(&client.tenant), &params)
        .map_err(|e| e.to_string())?
        .to_string();

    Ok(PendingSignIn {
        service,
        client,
        listener,
        verifier,
        state,
        redirect_uri,
        authorize_url,
    })
}

const DONE_PAGE: &str = "<!doctype html><html><head><meta charset=utf-8><title>FilePilot</title></head>\
<body style=\"font-family:system-ui,sans-serif;text-align:center;padding:48px\">\
<h2>{TITLE}</h2><p>{BODY}</p><p style=\"color:#888\">You can close this tab and return to FilePilot.</p></body></html>";

async fn respond(stream: &mut tokio::net::TcpStream, status: &str, title: &str, body: &str) {
    let html = DONE_PAGE.replace("{TITLE}", title).replace("{BODY}", body);
    let resp = format!(
        "HTTP/1.1 {}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        status,
        html.len(),
        html
    );
    let _ = stream.write_all(resp.as_bytes()).await;
    let _ = stream.shutdown().await;
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

impl PendingSignIn {
    /// Wait for the browser redirect (up to `timeout`), then exchange the
    /// authorization code for tokens.
    pub async fn finish(self, timeout: Duration) -> Result<SignInResult, String> {
        let deadline = Instant::now() + timeout;
        let code = loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err("Timed out waiting for the browser sign-in".to_string());
            }
            let (mut stream, _) = tokio::time::timeout(remaining, self.listener.accept())
                .await
                .map_err(|_| "Timed out waiting for the browser sign-in".to_string())?
                .map_err(|e| e.to_string())?;

            // Read the request head (we only need the request line).
            let mut buf = vec![0u8; 8192];
            let mut len = 0;
            while len < buf.len() {
                let n = match tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buf[len..])).await {
                    Ok(Ok(n)) => n,
                    _ => 0,
                };
                if n == 0 {
                    break;
                }
                len += n;
                if buf[..len].windows(4).any(|w| w == b"\r\n\r\n") {
                    break;
                }
            }
            let head = String::from_utf8_lossy(&buf[..len]);
            let target = head
                .lines()
                .next()
                .and_then(|l| l.split_whitespace().nth(1))
                .unwrap_or("/")
                .to_string();
            let url = match reqwest::Url::parse(&format!("http://localhost{}", target)) {
                Ok(u) => u,
                Err(_) => {
                    respond(&mut stream, "400 Bad Request", "Invalid request", "").await;
                    continue;
                }
            };
            let q: std::collections::HashMap<String, String> = url.query_pairs().into_owned().collect();

            if let Some(err) = q.get("error") {
                let desc = q.get("error_description").cloned().unwrap_or_default();
                respond(&mut stream, "200 OK", "Sign-in was not completed", &html_escape(&desc)).await;
                return Err(if err == "access_denied" {
                    "Sign-in was cancelled".to_string()
                } else {
                    format!("{} sign-in failed: {} {}", self.service.label(), err, desc)
                });
            }
            let Some(code) = q.get("code") else {
                // e.g. /favicon.ico — ignore and keep waiting.
                respond(&mut stream, "404 Not Found", "Not found", "").await;
                continue;
            };
            if q.get("state") != Some(&self.state) {
                respond(&mut stream, "400 Bad Request", "Sign-in rejected", "The response did not match this sign-in attempt.").await;
                return Err("Sign-in response did not match (state mismatch); please try again".to_string());
            }
            respond(
                &mut stream,
                "200 OK",
                &format!("Signed in to {}", self.service.label()),
                "FilePilot can now access your files.",
            )
            .await;
            break code.clone();
        };

        let tokens = token_request(
            self.service,
            &self.client,
            vec![
                ("grant_type", "authorization_code".to_string()),
                ("code", code),
                ("redirect_uri", self.redirect_uri.clone()),
                ("code_verifier", self.verifier.clone()),
            ],
            None,
        )
        .await?;
        let refresh_token = tokens.refresh_token.clone().filter(|t| !t.is_empty()).ok_or_else(|| {
            format!(
                "{} did not return a refresh token. Remove FilePilot from your account's connected apps and sign in again.",
                self.service.label()
            )
        })?;
        let account = account_label(self.service, &tokens.access_token).await;
        Ok(SignInResult { refresh_token, account })
    }
}

/// E-mail / name of the signed-in account (best effort, for display).
pub async fn account_label(service: OAuthService, access_token: &str) -> Option<String> {
    let client = http();
    let req = match service {
        OAuthService::GoogleDrive => client
            .get("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)")
            .bearer_auth(access_token),
        OAuthService::Dropbox => client
            .post("https://api.dropboxapi.com/2/users/get_current_account")
            .bearer_auth(access_token),
        OAuthService::OneDrive => client
            .get("https://graph.microsoft.com/v1.0/me?$select=userPrincipalName,mail,displayName")
            .bearer_auth(access_token),
    };
    let v: serde_json::Value = req.send().await.ok()?.error_for_status().ok()?.json().await.ok()?;
    let s = |p: &str| v.pointer(p).and_then(|x| x.as_str()).map(|x| x.to_string());
    match service {
        OAuthService::GoogleDrive => s("/user/emailAddress").or_else(|| s("/user/displayName")),
        OAuthService::Dropbox => s("/email").or_else(|| s("/name/display_name")),
        OAuthService::OneDrive => s("/mail").or_else(|| s("/userPrincipalName")).or_else(|| s("/displayName")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_matches_rfc7636_example() {
        // RFC 7636 appendix B.
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        assert_eq!(pkce_challenge(verifier), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }

    #[tokio::test]
    async fn sign_in_url_contains_pkce_and_redirect() {
        let p = begin_sign_in(OAuthService::GoogleDrive, OAuthClient::new("abc.apps.googleusercontent.com", None, None))
            .await
            .unwrap();
        assert!(p.authorize_url.starts_with("https://accounts.google.com/"));
        assert!(p.authorize_url.contains("code_challenge_method=S256"));
        assert!(p.authorize_url.contains("access_type=offline"));
        assert!(p.redirect_uri.starts_with("http://127.0.0.1:"));
    }
}
