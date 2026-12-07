// Settings cards: app updates, diagnostics for bug reports, settings backup.
import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { RefreshCw, Download, Clipboard, FolderOpen, Upload, Loader2, CheckCircle2, AlertTriangle } from 'lucide-react';
import { useUpdateStore } from '../../stores/updateStore';
import { useToastStore } from '../../stores/toastStore';
import { useModalStore } from '../../stores/modalStore';
import { restoreDurable } from '../../lib/durableStorage';

const card = 'bg-surface-3 border border-border rounded-2xl p-5 shadow-sm space-y-3';
const title = 'text-xs font-extrabold text-text-primary uppercase tracking-wider';
const text = 'text-xs text-text-secondary leading-relaxed';
const button =
  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-[12px] font-semibold text-text-primary disabled:opacity-50 disabled:pointer-events-none';
const primary =
  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-500 hover:bg-brand-600 text-white text-[12px] font-semibold disabled:opacity-50 disabled:pointer-events-none';

function ago(ms: number): string {
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  return `${Math.round(min / 60)} h ago`;
}

export function UpdatesCard() {
  const { status, version, error, lastChecked, autoCheck, checkNow, install, setAutoCheck, progress } = useUpdateStore();
  const busy = status === 'checking' || status === 'downloading' || status === 'installing';
  return (
    <div className={card}>
      <h4 className={title}>Updates</h4>
      <div className="flex items-center gap-2 text-[12px] text-text-primary">
        {status === 'checking' && (
          <>
            <Loader2 size={14} className="animate-spin" /> Checking for updates…
          </>
        )}
        {status === 'none' && (
          <>
            <CheckCircle2 size={14} className="text-emerald-500" /> FilePilot {__APP_VERSION__} is the latest version.
          </>
        )}
        {status === 'available' && (
          <>
            <Download size={14} className="text-brand-500" /> FilePilot {version} is available (you have {__APP_VERSION__}).
          </>
        )}
        {status === 'downloading' && (
          <>
            <Loader2 size={14} className="animate-spin" /> Downloading {version}
            {progress !== null ? ` (${Math.round(progress * 100)}%)` : ''}…
          </>
        )}
        {status === 'installing' && (
          <>
            <Loader2 size={14} className="animate-spin" /> Installing {version}. FilePilot will restart.
          </>
        )}
        {status === 'error' && (
          <>
            <AlertTriangle size={14} className="text-amber-500 shrink-0" />
            <span className="break-words">Could not check for updates: {error}</span>
          </>
        )}
        {status === 'idle' && <>You have FilePilot {__APP_VERSION__}.</>}
      </div>
      {lastChecked && status !== 'checking' && <p className="text-[11px] text-text-muted">Last checked {ago(lastChecked)}.</p>}
      <div className="flex flex-wrap items-center gap-2">
        {status === 'available' ? (
          <button className={primary} onClick={() => void install()}>
            <Download size={13} /> Install and restart
          </button>
        ) : (
          <button className={button} disabled={busy} onClick={() => void checkNow()}>
            <RefreshCw size={13} /> Check for updates
          </button>
        )}
        <label className="flex items-center gap-2 text-[12px] text-text-secondary ml-1 cursor-pointer">
          <input type="checkbox" checked={autoCheck} onChange={(e) => void setAutoCheck(e.target.checked)} />
          Check automatically
        </label>
      </div>
      <p className="text-[11px] text-text-muted">
        Updates come from the project's GitHub releases and are only installed if they carry the project's signature.
      </p>
    </div>
  );
}

export function DiagnosticsCard() {
  const toast = useToastStore((s) => s.addToast);
  const [busy, setBusy] = useState(false);
  const copy = async () => {
    setBusy(true);
    try {
      const report = await invoke<string>('get_diagnostics');
      await navigator.clipboard.writeText(report);
      toast('Diagnostics copied. Paste them into your bug report.', 'success');
    } catch (e) {
      toast(`Could not collect diagnostics: ${e}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={card}>
      <h4 className={title}>Troubleshooting</h4>
      <p className={text}>
        FilePilot keeps a log of the last 7 days. When you report a problem, copy the diagnostics (version, system and recent log
        lines) and paste them into the report. Passwords and tokens are hidden, but server names and file paths are included, so
        read it before posting it publicly.
      </p>
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={busy} onClick={() => void copy()}>
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Clipboard size={13} />} Copy diagnostics
        </button>
        <button className={button} onClick={() => invoke('open_log_folder').catch((e) => toast(String(e), 'error'))}>
          <FolderOpen size={13} /> Open logs folder
        </button>
      </div>
    </div>
  );
}

interface ImportSummary {
  profiles_added: number;
  profiles_existing: number;
  jobs_added: number;
  jobs_existing: number;
  settings: number;
}

export function BackupCard() {
  const toast = useToastStore((s) => s.addToast);
  const confirm = useModalStore((s) => s.confirm);
  const [busy, setBusy] = useState<'export' | 'import' | null>(null);

  const doExport = async () => {
    setBusy('export');
    try {
      if (await invoke<boolean>('export_app_settings')) toast('Settings exported.', 'success');
    } catch (e) {
      toast(`Could not export: ${e}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  const doImport = async () => {
    const ok = await confirm(
      'Import settings?',
      'Connections and scheduled jobs from the file are added (ones you already have are kept). Scripts, automations, pinned items and preferences are replaced by the ones in the file. FilePilot reloads afterwards.'
    );
    if (!ok) return;
    setBusy('import');
    try {
      const summary = await invoke<ImportSummary | null>('import_app_settings');
      if (!summary) return;
      toast(
        `Imported ${summary.profiles_added} connection(s) and ${summary.jobs_added} scheduled job(s)` +
          (summary.profiles_existing + summary.jobs_existing ? `; ${summary.profiles_existing + summary.jobs_existing} already existed` : '') +
          '. Reloading…',
        'success'
      );
      // Put the imported scripts etc. into this window, then reload it.
      await restoreDurable();
      setTimeout(() => window.location.reload(), 1200);
    } catch (e) {
      toast(`Could not import: ${e}`, 'error', 10000);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={card}>
      <h4 className={title}>Backup and moving to another computer</h4>
      <p className={text}>
        Export saves your connections, scheduled jobs, scripts, automations, pinned items and preferences to one file.
        Passwords, keys and tokens are not included: to move those, use the encrypted export in the Connections sidebar.
      </p>
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={busy !== null} onClick={() => void doExport()}>
          {busy === 'export' ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />} Export settings…
        </button>
        <button className={button} disabled={busy !== null} onClick={() => void doImport()}>
          {busy === 'import' ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />} Import settings…
        </button>
      </div>
    </div>
  );
}
