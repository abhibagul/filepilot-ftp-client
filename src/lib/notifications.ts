/**
 * Desktop notifications: transfers finished, scheduled jobs, a new version,
 * an external-editor upload that failed. By default only while FilePilot is
 * in the background; each kind can be turned off in Settings.
 */
import { getSetting, saveSetting } from './tauri-api';
import { useTransferStore } from '../stores/transferStore';

export type NotifyKind = 'transfers' | 'jobs' | 'update' | 'edit_failed' | 'agents';

export interface NotificationSettings {
  enabled: boolean;
  backgroundOnly: boolean;
  kinds: Record<NotifyKind, boolean>;
}

const KEYS: Record<NotifyKind, string> = {
  transfers: 'notify_transfers',
  jobs: 'notify_jobs',
  update: 'notify_update',
  edit_failed: 'notify_edit_failed',
  agents: 'notify_agents',
};

let settings: NotificationSettings = {
  enabled: true,
  backgroundOnly: true,
  kinds: { transfers: true, jobs: true, update: true, edit_failed: true, agents: true },
};

export function notificationSettings(): NotificationSettings {
  return settings;
}

export async function loadNotificationSettings(): Promise<NotificationSettings> {
  const read = async (k: string) => (await getSetting(k).catch(() => null)) !== 'false';
  settings = {
    enabled: await read('notify_enabled'),
    backgroundOnly: await read('notify_background_only'),
    kinds: {
      transfers: await read(KEYS.transfers),
      jobs: await read(KEYS.jobs),
      update: await read(KEYS.update),
      edit_failed: await read(KEYS.edit_failed),
      agents: await read(KEYS.agents),
    },
  };
  return settings;
}

export async function saveNotificationSettings(next: NotificationSettings): Promise<void> {
  settings = next;
  await saveSetting('notify_enabled', String(next.enabled));
  await saveSetting('notify_background_only', String(next.backgroundOnly));
  for (const k of Object.keys(KEYS) as NotifyKind[]) await saveSetting(KEYS[k], String(next.kinds[k]));
  if (next.enabled) await permitted();
}

let permission: boolean | null = null;

async function permitted(): Promise<boolean> {
  if (permission !== null) return permission;
  try {
    const n = await import('@tauri-apps/plugin-notification');
    permission = (await n.isPermissionGranted()) || (await n.requestPermission()) === 'granted';
  } catch {
    permission = false;
  }
  return permission;
}

/** Show a desktop notification of `kind`, if the user wants it now. */
export async function notifyDesktop(kind: NotifyKind, title: string, body: string, opts: { evenIfFocused?: boolean } = {}): Promise<void> {
  if (!settings.enabled || !settings.kinds[kind]) return;
  if (settings.backgroundOnly && !opts.evenIfFocused && document.hasFocus()) return;
  if (!(await permitted())) return;
  try {
    const n = await import('@tauri-apps/plugin-notification');
    n.sendNotification({ title, body });
  } catch {
    // Notifications are a convenience; never fail because of them.
  }
}

/** A test from Settings: always shown (if allowed). */
export async function sendTestNotification(): Promise<boolean> {
  permission = null;
  if (!(await permitted())) return false;
  const n = await import('@tauri-apps/plugin-notification');
  n.sendNotification({ title: 'FilePilot', body: 'Notifications are working.' });
  return true;
}

// ── Transfers: one notification per batch ──────────────────────────────

interface Batch {
  uploaded: number;
  downloaded: number;
  failed: number;
  started: number;
  firstError?: string;
}

let batch: Batch | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
/** Short batches the user watched finish are not worth a notification. */
const MIN_BATCH_MS = 8000;

function flushWhenIdle() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    if (!batch) return;
    if (useTransferStore.getState().transfers.size > 0) return flushWhenIdle();
    const b = batch;
    batch = null;
    if (Date.now() - b.started < MIN_BATCH_MS && b.failed === 0) return;
    const parts: string[] = [];
    if (b.uploaded) parts.push(`${b.uploaded} file${b.uploaded !== 1 ? 's' : ''} uploaded`);
    if (b.downloaded) parts.push(`${b.downloaded} downloaded`);
    if (b.failed) parts.push(`${b.failed} failed`);
    const title = b.failed ? 'Transfers finished with errors' : 'Transfers finished';
    const body = parts.join(', ') + (b.firstError ? `\n${b.firstError}` : '');
    notifyDesktop('transfers', title, body);
  }, 1500);
}

let installed = false;

/** Start listening for things worth a notification (once, at startup). */
export function installNotifications(): void {
  if (installed) return;
  installed = true;
  loadNotificationSettings().catch(() => {});
  window.addEventListener('filepilot:automation', (e) => {
    const ev = (e as CustomEvent).detail as { type: string; [k: string]: unknown };
    if (ev.type === 'upload_completed' || ev.type === 'download_completed' || ev.type === 'transfer_failed') {
      batch ??= { uploaded: 0, downloaded: 0, failed: 0, started: Date.now() };
      if (ev.type === 'upload_completed') batch.uploaded++;
      else if (ev.type === 'download_completed') batch.downloaded++;
      else {
        batch.failed++;
        batch.firstError ??= `${ev.file}: ${ev.error ?? 'failed'}`;
      }
      flushWhenIdle();
    } else if (ev.type === 'job_finished') {
      const ok = ev.status === 'success';
      notifyDesktop('jobs', `Scheduled job “${ev.job}” ${ok ? 'finished' : ev.status === 'partial' ? 'finished with errors' : 'failed'}`, String(ev.message ?? ''));
    }
  });
}

/** A new version: told once per version, even with FilePilot in front. */
export function notifyUpdate(version: string): void {
  const key = 'filepilot_update_notified';
  if (localStorage.getItem(key) === version) return;
  localStorage.setItem(key, version);
  notifyDesktop('update', `FilePilot ${version} is available`, 'Open FilePilot and choose “Install and restart” at the top.', { evenIfFocused: true });
}
