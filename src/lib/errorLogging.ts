// Send frontend errors to the backend log file, so "Copy diagnostics" shows
// what went wrong in the window too. Limited, so a loop that keeps failing
// cannot flood the log.
import { invoke } from '@tauri-apps/api/core';

const MAX_PER_MINUTE = 30;
let windowStart = 0;
let sent = 0;

function send(level: 'error' | 'warn', message: string) {
  const now = Date.now();
  if (now - windowStart > 60_000) {
    windowStart = now;
    sent = 0;
  }
  if (++sent > MAX_PER_MINUTE) return;
  invoke('log_frontend_msg', { msg: message.slice(0, 4000), level }).catch(() => {});
}

function describe(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}${value.stack ? `\n${value.stack}` : ''}`;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function installErrorLogging(): void {
  if (!(window as any).__TAURI_INTERNALS__) return;
  window.addEventListener('error', (e) => {
    send('error', `Uncaught ${describe(e.error ?? e.message)} (${e.filename}:${e.lineno})`);
  });
  window.addEventListener('unhandledrejection', (e) => {
    send('error', `Unhandled promise rejection: ${describe(e.reason)}`);
  });
  const original = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    original(...args);
    send('error', args.map(describe).join(' '));
  };
}
