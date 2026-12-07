//! Streams backed by a background task.
//!
//! Some uploads are performed by a spawned task that reads the data from one
//! end of an in-memory pipe ([`tokio::io::duplex`]). The caller gets the
//! other end wrapped in [`CompletionWriter`], whose `shutdown()` only
//! succeeds once the task reports that the server accepted the whole upload,
//! so "the transfer finished" really means the file is complete remotely.

use std::future::Future;
use std::pin::Pin;
use std::task::{Context, Poll};
use tokio::io::{AsyncWrite, DuplexStream};
use tokio::sync::oneshot;

/// Writer whose `shutdown()` waits for the background upload's result.
pub struct CompletionWriter {
    inner: DuplexStream,
    done: Option<oneshot::Receiver<Result<(), String>>>,
    /// Used in the error when the task disappears without reporting.
    what: &'static str,
}

impl CompletionWriter {
    pub fn new(inner: DuplexStream, done: oneshot::Receiver<Result<(), String>>, what: &'static str) -> Self {
        Self {
            inner,
            done: Some(done),
            what,
        }
    }
}

impl AsyncWrite for CompletionWriter {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match Pin::new(&mut self.inner).poll_shutdown(cx) {
            Poll::Pending => return Poll::Pending,
            Poll::Ready(Err(e)) => return Poll::Ready(Err(e)),
            Poll::Ready(Ok(())) => {}
        }
        if let Some(rx) = self.done.as_mut() {
            let res = match Pin::new(rx).poll(cx) {
                Poll::Pending => return Poll::Pending,
                Poll::Ready(r) => r,
            };
            let what = self.what;
            self.done = None;
            match res {
                Ok(Ok(())) => {}
                Ok(Err(msg)) => return Poll::Ready(Err(std::io::Error::other(msg))),
                Err(_) => {
                    return Poll::Ready(Err(std::io::Error::other(format!(
                        "{} upload task ended unexpectedly",
                        what
                    ))))
                }
            }
        }
        Poll::Ready(Ok(()))
    }
}
