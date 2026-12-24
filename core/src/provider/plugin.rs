use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::sync::atomic::{AtomicBool, Ordering};
use async_trait::async_trait;
use serde_json::json;
use std::pin::Pin;
use std::task::{Context, Poll};
use std::future::Future;
use tokio::io::{AsyncReadExt, AsyncWrite, DuplexStream};
use tokio::sync::{mpsc, oneshot};
use tokio::sync::RwLock;
use tokio_util::bytes::Bytes;
use base64::Engine;

use super::{
    ConnectionConfig, Protocol, ProviderCapabilities, ProviderError, ReadStream,
    RemoteEntry, TransferProvider, WriteStream,
};

// ── Plugin Bridge Definition ───────────────────────────────────────────

#[async_trait]
pub trait PluginBridge: Send + Sync {
    /// Send a request to the frontend plugin.
    async fn send_request(
        &self,
        plugin_id: &str,
        method: &str,
        params: serde_json::Value,
    ) -> Result<serde_json::Value, String>;
}

static PLUGIN_BRIDGE: OnceLock<Arc<dyn PluginBridge>> = OnceLock::new();

pub fn set_plugin_bridge(bridge: Arc<dyn PluginBridge>) {
    let _ = PLUGIN_BRIDGE.set(bridge);
}

pub fn get_plugin_bridge() -> Option<Arc<dyn PluginBridge>> {
    PLUGIN_BRIDGE.get().cloned()
}

// ── Active Stream Registry ─────────────────────────────────────────────

pub type StreamSender = mpsc::Sender<Result<Bytes, std::io::Error>>;

static ACTIVE_STREAMS: OnceLock<Mutex<HashMap<String, StreamSender>>> = OnceLock::new();

fn get_active_streams() -> &'static Mutex<HashMap<String, StreamSender>> {
    ACTIVE_STREAMS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn register_stream(stream_id: String, tx: StreamSender) {
    let mut streams = get_active_streams().lock().unwrap_or_else(|e| e.into_inner());
    streams.insert(stream_id, tx);
}

pub fn unregister_stream(stream_id: &str) -> Option<StreamSender> {
    let mut streams = get_active_streams().lock().unwrap_or_else(|e| e.into_inner());
    streams.remove(stream_id)
}

pub fn push_stream_chunk(stream_id: &str, chunk: Vec<u8>) -> Result<(), String> {
    let streams = get_active_streams().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(tx) = streams.get(stream_id) {
        let tx = tx.clone();
        tokio::spawn(async move {
            let _ = tx.send(Ok(Bytes::from(chunk))).await;
        });
        Ok(())
    } else {
        Err(format!("Stream ID '{}' not found in active registry", stream_id))
    }
}

pub fn close_stream(stream_id: &str) -> Result<(), String> {
    if unregister_stream(stream_id).is_some() {
        Ok(())
    } else {
        Err(format!("Stream ID '{}' not found to close", stream_id))
    }
}

// ── Plugin Provider Implementation ──────────────────────────────────────

pub struct PluginProvider {
    plugin_id: Arc<RwLock<String>>,
    protocol_name: Arc<RwLock<String>>,
    capabilities: Arc<RwLock<ProviderCapabilities>>,
    connected: Arc<AtomicBool>,
    /// Which of the plugin's open connections this is: sent with every
    /// request, so one plugin can have several open at once (two containers).
    /// FilePilot may choose it (option "fp_session") to know the connection.
    session: Arc<RwLock<String>>,
}

/// Adds the connection's session to a request's parameters.
fn with_session(mut params: serde_json::Value, session: &str) -> serde_json::Value {
    if let Some(map) = params.as_object_mut() {
        map.insert("session".to_string(), json!(session));
    }
    params
}

/// The writer of an upload to a plugin connection: closing it waits until the
/// plugin has written the last part, so a failure there reaches the transfer.
struct PluginWriter {
    inner: DuplexStream,
    done: Option<oneshot::Receiver<Result<(), String>>>,
}

impl AsyncWrite for PluginWriter {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write(cx, buf)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match Pin::new(&mut self.inner).poll_shutdown(cx) {
            Poll::Ready(Ok(())) => {}
            other => return other,
        }
        let Some(done) = self.done.as_mut() else { return Poll::Ready(Ok(())) };
        match Pin::new(done).poll(cx) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(result) => {
                self.done = None;
                match result {
                    Ok(Ok(())) => Poll::Ready(Ok(())),
                    Ok(Err(e)) => Poll::Ready(Err(std::io::Error::other(e))),
                    Err(_) => Poll::Ready(Err(std::io::Error::other("The plugin stopped writing the file"))),
                }
            }
        }
    }
}

impl PluginProvider {
    pub fn new() -> Self {
        Self {
            plugin_id: Arc::new(RwLock::new(String::new())),
            protocol_name: Arc::new(RwLock::new("Custom Plugin".to_string())),
            capabilities: Arc::new(RwLock::new(ProviderCapabilities::default())),
            connected: Arc::new(AtomicBool::new(false)),
            session: Arc::new(RwLock::new(String::new())),
        }
    }

    async fn get_bridge(&self) -> Result<Arc<dyn PluginBridge>, ProviderError> {
        get_plugin_bridge().ok_or_else(|| {
            ProviderError::Other("Plugin system bridge is not initialized".to_string())
        })
    }

    async fn call_plugin(
        &self,
        method: &str,
        params: serde_json::Value,
    ) -> Result<serde_json::Value, ProviderError> {
        let bridge = self.get_bridge().await?;
        let plugin_id = self.plugin_id.read().await;
        let session = self.session.read().await.clone();
        bridge
            .send_request(&plugin_id, method, with_session(params, &session))
            .await
            .map_err(|e| ProviderError::Other(e))
    }
}

#[async_trait]
impl TransferProvider for PluginProvider {
    fn name(&self) -> &str {
        // We leak the string to return &str. Safe because there are few dynamic connections.
        let name_guard = self.protocol_name.try_read();
        match name_guard {
            Ok(n) => Box::leak(n.clone().into_boxed_str()),
            Err(_) => "Custom Plugin",
        }
    }

    fn protocol(&self) -> Protocol {
        Protocol::Custom
    }

    fn capabilities(&self) -> ProviderCapabilities {
        let caps = self.capabilities.try_read();
        match caps {
            Ok(c) => c.clone(),
            Err(_) => ProviderCapabilities::default(),
        }
    }

    async fn connect(&mut self, config: &ConnectionConfig) -> Result<(), ProviderError> {
        let plugin_id = config
            .options
            .get("plugin_id")
            .cloned()
            .ok_or_else(|| ProviderError::Other("Missing 'plugin_id' in options".to_string()))?;
        
        let protocol_name = config
            .options
            .get("custom_protocol_name")
            .cloned()
            .unwrap_or_else(|| "custom".to_string());
        let session = config
            .options
            .get("fp_session")
            .filter(|s| !s.is_empty())
            .cloned()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

        // Cache details in provider
        {
            *self.session.write().await = session.clone();
            let mut id_guard = self.plugin_id.write().await;
            *id_guard = plugin_id.clone();
            let mut name_guard = self.protocol_name.write().await;
            *name_guard = protocol_name;
        }

        // Establish connection via bridge
        let bridge = self.get_bridge().await?;
        let val = bridge
            .send_request(
                &plugin_id,
                "connect",
                json!({
                    "host": config.host,
                    "port": config.port,
                    "username": config.username,
                    "credential_id": config.credential_id,
                    "options": config.options,
                    "session": session,
                }),
            )
            .await
            .map_err(|e| ProviderError::ConnectionFailed(e))?;

        // Extract capabilities if returned from plugin connect
        if let Some(caps_val) = val.get("capabilities") {
            if let Ok(caps) = serde_json::from_value::<ProviderCapabilities>(caps_val.clone()) {
                let mut caps_guard = self.capabilities.write().await;
                *caps_guard = caps;
            }
        }

        self.connected.store(true, Ordering::SeqCst);
        Ok(())
    }

    async fn disconnect(&mut self) -> Result<(), ProviderError> {
        if self.connected.load(Ordering::SeqCst) {
            let _ = self.call_plugin("disconnect", json!({})).await;
            self.connected.store(false, Ordering::SeqCst);
        }
        Ok(())
    }

    async fn is_connected(&self) -> bool {
        self.connected.load(Ordering::SeqCst)
    }

    async fn list_dir(&self, path: &str) -> Result<Vec<RemoteEntry>, ProviderError> {
        let val = self.call_plugin("list_dir", json!({ "path": path })).await?;
        serde_json::from_value(val).map_err(|e| {
            ProviderError::Protocol(format!("Failed to deserialize RemoteEntry list: {}", e))
        })
    }

    async fn mkdir(&self, path: &str, recursive: bool) -> Result<(), ProviderError> {
        self.call_plugin("mkdir", json!({ "path": path, "recursive": recursive })).await?;
        Ok(())
    }

    async fn rmdir(&self, path: &str, recursive: bool) -> Result<(), ProviderError> {
        self.call_plugin("rmdir", json!({ "path": path, "recursive": recursive })).await?;
        Ok(())
    }

    async fn stat(&self, path: &str) -> Result<RemoteEntry, ProviderError> {
        let val = self.call_plugin("stat", json!({ "path": path })).await?;
        serde_json::from_value(val).map_err(|e| {
            ProviderError::Protocol(format!("Failed to deserialize RemoteEntry: {}", e))
        })
    }

    async fn read_file(&self, path: &str, offset: u64) -> Result<ReadStream, ProviderError> {
        let stream_id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = mpsc::channel(100);

        register_stream(stream_id.clone(), tx);

        // Notify frontend to start streaming the download
        let bridge = self.get_bridge().await?;
        let plugin_id = self.plugin_id.read().await.clone();
        let session = self.session.read().await.clone();
        let path_clone = path.to_string();
        
        tokio::spawn(async move {
            let res = bridge
                .send_request(
                    &plugin_id,
                    "read_file",
                    json!({
                        "path": path_clone,
                        "offset": offset,
                        "stream_id": stream_id,
                        "session": session,
                    }),
                )
                .await;

            if let Err(e) = res {
                let _ = unregister_stream(&stream_id);
                tracing::error!("read_file bridge call failed: {}", e);
            }
        });

        // Convert the mpsc receiver into an AsyncRead stream using StreamReader and futures::stream::unfold
        let stream = futures::stream::unfold(rx, |mut rx| async move {
            let item = rx.recv().await;
            item.map(|val| (val, rx))
        });
        let reader = tokio_util::io::StreamReader::new(Box::pin(stream));
        Ok(Box::pin(reader))
    }

    async fn write_file(
        &self,
        path: &str,
        offset: u64,
        total_size: Option<u64>,
    ) -> Result<WriteStream, ProviderError> {
        let stream_id = uuid::Uuid::new_v4().to_string();
        
        // Notify frontend to start upload
        self.call_plugin(
            "write_file_start",
            json!({
                "path": path,
                "offset": offset,
                "total_size": total_size,
                "stream_id": stream_id,
            }),
        )
        .await?;

        let (mut reader, writer) = tokio::io::duplex(256 * 1024);
        let bridge = self.get_bridge().await?;
        let plugin_id = self.plugin_id.read().await.clone();
        let session = self.session.read().await.clone();
        let stream_id_clone = stream_id.clone();
        let (done_tx, done_rx) = oneshot::channel();

        // Spawn background task to read from duplex writer, base64 encode, and push via bridge requests
        tokio::spawn(async move {
            let mut buffer = vec![0u8; 64 * 1024]; // 64KB chunks
            loop {
                match reader.read(&mut buffer).await {
                    Ok(0) => {
                        // EOF: the plugin finishes the file; closing the writer waits for it.
                        let res = bridge
                            .send_request(
                                &plugin_id,
                                "write_file_end",
                                json!({ "stream_id": stream_id_clone, "session": session }),
                            )
                            .await;
                        let _ = done_tx.send(res.map(|_| ()));
                        break;
                    }
                    Ok(n) => {
                        let chunk = &buffer[..n];
                        let chunk_b64 = base64::prelude::BASE64_STANDARD.encode(chunk);
                        let res = bridge
                            .send_request(
                                &plugin_id,
                                "write_chunk",
                                json!({
                                    "stream_id": stream_id_clone,
                                    "data": chunk_b64,
                                    "session": session,
                                }),
                            )
                            .await;
                        if let Err(e) = res {
                            tracing::error!("write_chunk bridge call failed: {}", e);
                            let _ = done_tx.send(Err(e));
                            break;
                        }
                    }
                    Err(e) => {
                        tracing::error!("duplex read failed: {}", e);
                        let _ = done_tx.send(Err(e.to_string()));
                        break;
                    }
                }
            }
        });

        Ok(Box::pin(PluginWriter { inner: writer, done: Some(done_rx) }))
    }

    async fn delete_file(&self, path: &str) -> Result<(), ProviderError> {
        self.call_plugin("delete_file", json!({ "path": path })).await?;
        Ok(())
    }

    async fn rename(&self, from: &str, to: &str) -> Result<(), ProviderError> {
        self.call_plugin("rename", json!({ "from": from, "to": to })).await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncWriteExt;

    #[test]
    fn every_request_carries_its_connection() {
        let p = with_session(json!({ "path": "/etc" }), "s1");
        assert_eq!(p, json!({ "path": "/etc", "session": "s1" }));
    }

    #[tokio::test]
    async fn closing_an_upload_waits_for_the_plugin_and_reports_its_failure() {
        let (reader, writer) = tokio::io::duplex(64);
        let (tx, rx) = oneshot::channel();
        let mut w = PluginWriter { inner: writer, done: Some(rx) };
        w.write_all(b"hello").await.unwrap();
        let plugin = tokio::spawn(async move {
            let mut reader = reader;
            let mut got = Vec::new();
            reader.read_to_end(&mut got).await.unwrap();
            assert_eq!(got, b"hello");
            let _ = tx.send(Err("No space left in the container".to_string()));
        });
        let err = w.shutdown().await.unwrap_err();
        assert!(err.to_string().contains("No space left"));
        plugin.await.unwrap();
    }
}
