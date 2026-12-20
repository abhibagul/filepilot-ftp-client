import { useEffect, useState, type ReactNode } from 'react';
import { Bell, ShieldCheck, History, FilePen, Send, Monitor, FolderSearch, CheckCircle2, Loader2, Link2 } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { getSetting, saveSetting } from '../../../lib/tauri-api';
import { useToastStore } from '../../../stores/toastStore';
import {
  loadNotificationSettings,
  saveNotificationSettings,
  sendTestNotification,
  type NotificationSettings,
  type NotifyKind,
} from '../../../lib/notifications';

/** The same card look as the other General settings. */
export const settingsCard = 'space-y-3 p-4 bg-surface-3 rounded-2xl border border-border shadow-sm';

/** A heading for a group of settings cards. */
export function SettingsSection({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div>
        <h4 className="text-[11px] font-bold uppercase tracking-wider text-text-muted">{title}</h4>
        {description && <p className="text-[11px] text-text-secondary mt-0.5">{description}</p>}
      </div>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

/** On/off switch matching the existing settings. */
export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 ${
        checked ? 'bg-[#00b857]' : 'bg-border-hover'
      }`}
    >
      <span className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-surface-3 shadow transition duration-200 ${checked ? 'translate-x-4' : 'translate-x-0'}`} />
    </button>
  );
}

/** A card with an icon, a title, a description and (optionally) a switch on the right. */
export function SettingRow({
  icon,
  title,
  description,
  checked,
  onChange,
  children,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  checked?: boolean;
  onChange?: (v: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <div className={settingsCard}>
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-[#00b857]">{icon}</span>
            <span className="font-extrabold text-text-primary text-xs">{title}</span>
          </div>
          <span className="text-[11px] text-text-secondary block leading-normal">{description}</span>
        </div>
        {onChange && checked !== undefined && <Switch checked={checked} onChange={onChange} label={title} />}
      </div>
      {children && <div className="pt-3 border-t border-border">{children}</div>}
    </div>
  );
}

const saveFlag = (key: string, value: boolean) =>
  saveSetting(key, value ? 'true' : 'false').catch((e) => useToastStore.getState().addToast(`Could not save: ${e}`, 'error'));

// ── Notifications ───────────────────────────────────────────────────────

const KIND_LABELS: Record<NotifyKind, string> = {
  transfers: 'Transfers finished (one message per batch)',
  jobs: 'Scheduled jobs finished or failed',
  update: 'A new version of FilePilot is available',
  edit_failed: 'A file edited in your editor could not be uploaded',
  agents: 'An AI agent asks you to allow something',
};

export function NotificationsCard() {
  const toast = useToastStore((s) => s.addToast);
  const [n, setN] = useState<NotificationSettings | null>(null);
  useEffect(() => {
    loadNotificationSettings().then(setN);
  }, []);
  if (!n) return null;
  const change = (next: NotificationSettings) => {
    setN(next);
    saveNotificationSettings(next).catch((e) => toast(`Could not save: ${e}`, 'error'));
  };
  const row = 'flex items-center justify-between gap-3 text-xs text-text-primary';
  return (
    <SettingRow
      icon={<Bell size={14} />}
      title="Desktop notifications"
      description="Messages from your system, so you can work in another app while FilePilot transfers."
      checked={n.enabled}
      onChange={(enabled) => change({ ...n, enabled })}
    >
      {n.enabled && (
        <div className="space-y-2.5">
          <div className={row}>
            <span>
              Only while FilePilot is in the background
              <span className="block text-[11px] text-text-muted">New versions are always announced.</span>
            </span>
            <Switch checked={n.backgroundOnly} onChange={(backgroundOnly) => change({ ...n, backgroundOnly })} label="Only while FilePilot is in the background" />
          </div>
          <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted pt-1">Tell me when</div>
          {(Object.keys(KIND_LABELS) as NotifyKind[]).map((k) => (
            <div key={k} className={row}>
              <span>{KIND_LABELS[k]}</span>
              <Switch checked={n.kinds[k]} onChange={(v) => change({ ...n, kinds: { ...n.kinds, [k]: v } })} label={KIND_LABELS[k]} />
            </div>
          ))}
          <button
            type="button"
            onClick={async () => {
              if (!(await sendTestNotification())) toast('Notifications are blocked for FilePilot in your system settings.', 'warning', 8000);
            }}
            className="inline-flex items-center gap-1.5 h-7 px-3 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-[11px] font-semibold text-text-primary cursor-pointer"
          >
            <Send size={12} /> Send a test notification
          </button>
        </div>
      )}
    </SettingRow>
  );
}

// ── Verify uploads / restore session ────────────────────────────────────

export function VerifyUploadsCard() {
  const [on, setOn] = useState(true);
  useEffect(() => {
    getSetting('verify_uploads').then((v) => setOn(v !== 'false')).catch(() => {});
  }, []);
  return (
    <SettingRow
      icon={<ShieldCheck size={14} />}
      title="Verify uploads"
      description="Check each uploaded file's size on the server and retry uploads cut short by the network. Costs one extra request per file."
      checked={on}
      onChange={(v) => {
        setOn(v);
        saveFlag('verify_uploads', v);
      }}
    />
  );
}

export function RestoreSessionCard() {
  const [on, setOn] = useState(true);
  useEffect(() => {
    getSetting('restore_session').then((v) => setOn(v !== 'false')).catch(() => {});
  }, []);
  return (
    <SettingRow
      icon={<History size={14} />}
      title="Restore last session"
      description="Reopen your tabs and connections when FilePilot starts. Connections with a saved password reconnect on their own; others show a Reconnect button."
      checked={on}
      onChange={(v) => {
        setOn(v);
        saveFlag('restore_session', v);
      }}
    />
  );
}

/** sftp:// and ftp:// links open in FilePilot (Windows: per-user registry). */
export function ServerLinksCard() {
  const [state, setState] = useState<{ supported: boolean; registered: boolean; dev_build?: boolean } | null>(null);
  useEffect(() => {
    invoke<{ supported: boolean; registered: boolean; dev_build?: boolean }>('link_handler_status').then(setState).catch(() => setState(null));
  }, []);
  if (!state?.supported) return null;
  return (
    <SettingRow
      icon={<Link2 size={14} />}
      title="Open sftp:// and ftp:// links with FilePilot"
      description={
        state.dev_build
          ? 'This is a development build: links open it only while npm run tauri dev is running (on its own it cannot load its screens). To try links without it, switch this on in the installed FilePilot.'
          : 'Links in a browser or a document open here: a saved server opens at once, a new one opens filled in. Switching this off gives the links back to the program that had them.'
      }
      checked={state.registered}
      onChange={(v) => {
        invoke<{ supported: boolean; registered: boolean; dev_build?: boolean }>('set_link_handler', { on: v })
          .then(setState)
          .catch((e) => useToastStore.getState().addToast(`Could not change it: ${e}`, 'error', 6000));
      }}
    />
  );
}

// ── External editor ─────────────────────────────────────────────────────

interface InstalledEditor {
  name: string;
  path: string;
  icon?: string | null;
}

function Badge({ name }: { name: string }) {
  const letters = name
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  return <span className="w-7 h-7 rounded-md bg-brand-500/15 text-brand-500 text-[11px] font-bold flex items-center justify-center">{letters}</span>;
}

export function ExternalEditorCard() {
  const [editors, setEditors] = useState<InstalledEditor[] | null>(null);
  const [value, setValue] = useState('');
  const [otherOpen, setOtherOpen] = useState(false);

  useEffect(() => {
    getSetting('external_editor').then((v) => setValue(v || '')).catch(() => {});
    invoke<InstalledEditor[]>('detect_editors')
      .then((list) => setEditors(Array.isArray(list) ? list.filter((e) => e && typeof e.path === 'string') : []))
      .catch(() => setEditors([]));
  }, []);

  const choose = (path: string) => {
    setValue(path);
    saveSetting('external_editor', path).catch(() => {});
  };
  const isKnown = !value || (editors ?? []).some((e) => e.path === value);
  const showOther = otherOpen || !isKnown;

  const tile = (selected: boolean) =>
    `relative flex flex-col items-center justify-center gap-1.5 w-[104px] h-[84px] px-2 rounded-xl border text-center cursor-pointer transition-colors ${
      selected ? 'border-brand-500 bg-brand-500/10' : 'border-border bg-surface-1 hover:border-border-hover hover:bg-surface-hover'
    }`;

  return (
    <SettingRow
      icon={<FilePen size={14} />}
      title="Editor for “Edit in My Editor”"
      description="Right-click a server file → Edit in My Editor: it opens in this program and every save is uploaded."
    >
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Editor">
        <button
          type="button"
          role="radio"
          aria-checked={!value && !otherOpen}
          onClick={() => {
            setOtherOpen(false);
            choose('');
          }}
          className={tile(!value && !otherOpen)}
        >
          <Monitor size={24} className="text-text-secondary" />
          <span className="text-[11px] font-semibold text-text-primary leading-tight">System default</span>
          {!value && !otherOpen && <CheckCircle2 size={13} className="absolute top-1.5 right-1.5 text-brand-500" />}
        </button>
        {editors === null && (
          <span className="flex items-center gap-1.5 px-3 text-[11px] text-text-muted">
            <Loader2 size={12} className="animate-spin" /> Looking for editors…
          </span>
        )}
        {(editors ?? []).map((e) => {
          const selected = value === e.path && !otherOpen;
          return (
            <button
              key={e.path}
              type="button"
              role="radio"
              aria-checked={selected}
              title={e.path}
              onClick={() => {
                setOtherOpen(false);
                choose(e.path);
              }}
              className={tile(selected)}
            >
              {e.icon ? <img src={e.icon} alt="" className="w-7 h-7 object-contain" /> : <Badge name={e.name} />}
              <span className="text-[11px] font-semibold text-text-primary leading-tight line-clamp-2">{e.name}</span>
              {selected && <CheckCircle2 size={13} className="absolute top-1.5 right-1.5 text-brand-500" />}
            </button>
          );
        })}
        <button type="button" role="radio" aria-checked={showOther} onClick={() => setOtherOpen(true)} className={tile(showOther)}>
          <FolderSearch size={24} className="text-text-secondary" />
          <span className="text-[11px] font-semibold text-text-primary leading-tight">Other…</span>
          {showOther && <CheckCircle2 size={13} className="absolute top-1.5 right-1.5 text-brand-500" />}
        </button>
      </div>
      {showOther && (
        <div className="flex gap-2 mt-3">
          <input
            value={isKnown ? '' : value}
            onChange={(e) => setValue(e.target.value)}
            onBlur={(e) => choose(e.target.value.trim())}
            placeholder="Program to open files with"
            aria-label="Editor program"
            className="flex-1 h-8 px-3 rounded-lg border border-border bg-surface-1 text-xs text-text-primary focus:outline-none focus:border-brand-500"
          />
          <button
            type="button"
            onClick={async () => {
              const picked = await invoke<string | null>('pick_file', { title: 'Choose your editor', directory: null }).catch(() => null);
              if (picked) choose(picked);
            }}
            className="h-8 px-3 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-[11px] font-semibold text-text-primary cursor-pointer"
          >
            Browse…
          </button>
        </div>
      )}
      {editors !== null && editors.length === 0 && !showOther && (
        <p className="mt-2 text-[11px] text-text-muted">No code editors were found, so your system's default app is used. Choose Other… to pick a program.</p>
      )}
    </SettingRow>
  );
}
