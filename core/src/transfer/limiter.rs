//! Bandwidth limiting shared by every stream that draws from it.
//!
//! A token bucket: each chunk sent takes its size in tokens, and tokens come
//! back at the configured rate. Streams that share one limiter (all files of
//! a folder copy, the segments of a parallel download, or every transfer in
//! the app for the global limit) therefore share the rate between them,
//! instead of each running at the full limit.

use chrono::Timelike;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// A slower rate that applies during certain hours of the day.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BandwidthWindow {
    /// Bytes per second while the window is active (0 = unlimited).
    pub limit: u64,
    /// First hour of the window (0..=23, local time).
    pub start_hour: u32,
    /// Hour the window ends (exclusive, 0..=24). A window may cross midnight.
    pub end_hour: u32,
}

impl BandwidthWindow {
    pub fn contains(&self, hour: u32) -> bool {
        if self.start_hour == self.end_hour {
            return false;
        }
        if self.start_hour < self.end_hour {
            hour >= self.start_hour && hour < self.end_hour
        } else {
            hour >= self.start_hour || hour < self.end_hour
        }
    }
}

struct Bucket {
    /// Tokens available; negative while senders are ahead of the rate.
    tokens: f64,
    last: Instant,
}

pub struct RateLimiter {
    rate: AtomicU64,
    window: Mutex<Option<BandwidthWindow>>,
    bucket: Mutex<Bucket>,
}

impl Default for RateLimiter {
    fn default() -> Self {
        Self::new(0)
    }
}

/// Never let more than this much time's worth of tokens pile up, so an idle
/// period is not followed by a burst far above the limit.
const MAX_BURST: Duration = Duration::from_millis(250);

/// Smallest pause worth sleeping for; shorter debts are carried over
/// (timers on Windows are ~15 ms coarse anyway).
const MIN_SLEEP: Duration = Duration::from_millis(20);

fn min_nonzero(a: u64, b: u64) -> u64 {
    match (a, b) {
        (0, x) | (x, 0) => x,
        (a, b) => a.min(b),
    }
}

impl RateLimiter {
    /// `rate` in bytes per second; 0 = unlimited.
    pub fn new(rate: u64) -> Self {
        Self {
            rate: AtomicU64::new(rate),
            window: Mutex::new(None),
            bucket: Mutex::new(Bucket { tokens: 0.0, last: Instant::now() }),
        }
    }

    pub fn set_rate(&self, rate: u64) {
        self.rate.store(rate, Ordering::Relaxed);
    }

    /// The rate set with `set_rate` (ignoring any time window).
    pub fn base_rate(&self) -> u64 {
        self.rate.load(Ordering::Relaxed)
    }

    pub fn set_window(&self, window: Option<BandwidthWindow>) {
        *self.window.lock().unwrap_or_else(|e| e.into_inner()) = window;
    }

    /// The rate in force at `hour` (local time): the stricter of the base
    /// rate and an active time window.
    pub fn rate_at_hour(&self, hour: u32) -> u64 {
        let base = self.base_rate();
        match *self.window.lock().unwrap_or_else(|e| e.into_inner()) {
            Some(w) if w.contains(hour) => min_nonzero(base, w.limit),
            _ => base,
        }
    }

    /// The rate in force right now (bytes/s, 0 = unlimited).
    pub fn effective_rate(&self) -> u64 {
        self.rate_at_hour(chrono::Local::now().hour())
    }

    /// Take `bytes` from the bucket and return how long the caller should
    /// wait to stay within the rate.
    pub fn reserve(&self, bytes: u64) -> Duration {
        let rate = self.effective_rate();
        let mut b = self.bucket.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        if rate == 0 {
            b.tokens = 0.0;
            b.last = now;
            return Duration::ZERO;
        }
        let rate = rate as f64;
        let refill = now.duration_since(b.last).as_secs_f64() * rate;
        b.tokens = (b.tokens + refill).min(rate * MAX_BURST.as_secs_f64());
        b.last = now;
        b.tokens -= bytes as f64;
        if b.tokens >= 0.0 {
            Duration::ZERO
        } else {
            Duration::from_secs_f64(-b.tokens / rate)
        }
    }

    /// Account for `bytes` just sent, sleeping as long as needed.
    pub async fn consume(&self, bytes: u64) {
        let wait = self.reserve(bytes);
        if wait >= MIN_SLEEP {
            tokio::time::sleep(wait).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_hours() {
        let day = BandwidthWindow { limit: 1, start_hour: 9, end_hour: 17 };
        assert!(day.contains(9) && day.contains(16));
        assert!(!day.contains(17) && !day.contains(8));
        let night = BandwidthWindow { limit: 1, start_hour: 22, end_hour: 6 };
        assert!(night.contains(23) && night.contains(0) && night.contains(5));
        assert!(!night.contains(6) && !night.contains(12));
    }

    #[test]
    fn stricter_limit_wins() {
        let l = RateLimiter::new(1000);
        l.set_window(Some(BandwidthWindow { limit: 100, start_hour: 0, end_hour: 24 }));
        assert_eq!(l.rate_at_hour(3), 100);
        l.set_rate(0);
        assert_eq!(l.rate_at_hour(3), 100);
        l.set_window(Some(BandwidthWindow { limit: 0, start_hour: 0, end_hour: 24 }));
        l.set_rate(500);
        assert_eq!(l.rate_at_hour(3), 500);
    }

    /// Several streams sharing one limiter together stay near the rate.
    #[tokio::test]
    async fn shared_rate_is_respected() {
        let limiter = std::sync::Arc::new(RateLimiter::new(400 * 1024)); // 400 KiB/s
        let start = Instant::now();
        let mut tasks = Vec::new();
        for _ in 0..4 {
            let l = limiter.clone();
            tasks.push(tokio::spawn(async move {
                for _ in 0..10 {
                    l.consume(16 * 1024).await; // 4 x 160 KiB = 640 KiB
                }
            }));
        }
        for t in tasks {
            t.await.unwrap();
        }
        let secs = start.elapsed().as_secs_f64();
        // 640 KiB at 400 KiB/s takes ~1.6 s; without sharing it would be ~0.4 s.
        assert!(secs > 1.2, "too fast: {secs}s");
        assert!(secs < 3.0, "too slow: {secs}s");
    }
}
