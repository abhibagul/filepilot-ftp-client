// Settings cards: app updates, diagnostics for bug reports, settings backup.
import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Download, Upload, Loader2 } from 'lucide-react';
import { useToastStore } from '../../stores/toastStore';
import { useModalStore } from '../../stores/modalStore';
import { restoreDurable } from '../../lib/durableStorage';

const card = 'bg-surface-3 border border-border rounded-2xl p-5 shadow-sm space-y-3';
const title = 'text-xs font-extrabold text-text-primary uppercase tracking-wider';
const text = 'text-xs text-text-secondary leading-relaxed';
const button =
  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-[12px] font-semibold text-text-primary disabled:opacity-50 disabled:pointer-events-none';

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
