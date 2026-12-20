// Settings → About and Credits.
import { useEffect, useState, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  AlertTriangle,
  ArrowUpRight,
  Bug,
  CheckCircle2,
  Clipboard,
  Copy,
  Download,
  FolderOpen,
  Code2,
  Heart,
  Lightbulb,
  Loader2,
  RefreshCw,
  ScrollText,
  Sparkles,
} from 'lucide-react';
import { BrandMark } from '../../ui/BrandMark';
import { useUpdateStore } from '../../../stores/updateStore';
import { useToastStore } from '../../../stores/toastStore';

const REPO = 'https://github.com/abhibagul/filepilot-ftp-client';

interface AppInfo {
  version: string;
  os: string;
  os_version: string;
  arch: string;
  webview?: string | null;
  debug: boolean;
  data_dir?: string | null;
  log_dir?: string | null;
}

const PROTOCOLS = ['SFTP', 'FTP', 'FTPS', 'WebDAV', 'Amazon S3', 'Google Drive', 'Dropbox', 'OneDrive', 'Azure Blob', 'Google Cloud Storage', 'Alibaba OSS', 'Tencent COS', 'Huawei OBS'];

const open = (url: string) => void openUrl(url).catch(() => window.open(url, '_blank', 'noopener'));

function ago(ms: number): string {
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}

export function AboutTab({ onShowCredits }: { onShowCredits?: () => void }) {
  const toast = useToastStore((s) => s.addToast);
  const [info, setInfo] = useState<AppInfo | null>(null);
  useEffect(() => {
    invoke<AppInfo>('app_info').then(setInfo).catch(() => {});
  }, []);
  const version = info?.version ?? __APP_VERSION__;

  const copy = (text: string, what: string) =>
    void navigator.clipboard
      .writeText(text)
      .then(() => toast(`${what} copied.`, 'success', 2000))
      .catch(() => {});

  return (
    <div className="text-left">
      <div className="max-w-2xl mx-auto space-y-8 py-1">
        <Hero version={version} debug={!!info?.debug} />

        <Section title="This copy" delay={80}>
          <div className="rounded-xl border border-border bg-surface-1 divide-y divide-border overflow-hidden">
            <Row label="Version" value={`${version}${info?.debug ? ' (development build)' : ''}`} onCopy={() => copy(version, 'Version')} />
            <Row
              label="System"
              value={info ? `${info.os} ${info.os_version}`.trim() + ` · ${info.arch}` : '…'}
              onCopy={info ? () => copy(`${info.os} ${info.os_version} ${info.arch}`, 'System') : undefined}
            />
            {info?.webview && <Row label="Web engine" value={info.webview} />}
            <Row
              label="Data"
              value={info?.data_dir ?? '…'}
              mono
              action={
                <SmallButton onClick={() => invoke('open_data_folder').catch((e) => toast(String(e), 'error'))}>
                  <FolderOpen size={12} /> Open
                </SmallButton>
              }
            />
            <Row
              label="Logs"
              value={info?.log_dir ?? '…'}
              mono
              hint="The last 7 days"
              action={
                <SmallButton onClick={() => invoke('open_log_folder').catch((e) => toast(String(e), 'error'))}>
                  <FolderOpen size={12} /> Open
                </SmallButton>
              }
            />
          </div>
          <Diagnostics />
        </Section>

        <Section title="Help and feedback" delay={160}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <LinkTile
              icon={<Bug size={16} />}
              title="Report a problem"
              detail="Tell what happened; paste the diagnostics."
              onClick={() => open(`${REPO}/issues/new`)}
            />
            <LinkTile
              icon={<Lightbulb size={16} />}
              title="Suggest an idea"
              detail="What would make FilePilot better for you?"
              onClick={() => open(`${REPO}/issues/new?labels=idea`)}
            />
            <LinkTile icon={<ScrollText size={16} />} title="Release notes" detail="What changed in each version." onClick={() => open(`${REPO}/releases`)} />
            <LinkTile icon={<Code2 size={16} />} title="Source code" detail="FilePilot is open source (MIT)." onClick={() => open(REPO)} />
          </div>
        </Section>

        <footer className="flex flex-wrap items-center justify-between gap-3 pt-2 pb-2 text-[11.5px] text-text-muted animate-fade-in" style={{ animationDelay: '240ms' }}>
          <span>MIT License · © {new Date().getFullYear()} Abhishek Bagul</span>
          {onShowCredits && (
            <button
              type="button"
              onClick={onShowCredits}
              className="inline-flex items-center gap-1.5 text-text-secondary hover:text-text-primary bg-transparent border-none p-0 cursor-pointer"
            >
              <Heart size={12} className="text-rose-500" /> Built with open source
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}

/** The mark, the name, what it is, and where this version stands. */
function Hero({ version, debug }: { version: string; debug: boolean }) {
  const { status, version: newVersion, error, lastChecked, autoCheck, checkNow, install, setAutoCheck, progress } = useUpdateStore();
  const busy = status === 'checking' || status === 'downloading' || status === 'installing';

  const state: { tone: 'ok' | 'new' | 'busy' | 'warn' | 'plain'; text: string } =
    status === 'checking'
      ? { tone: 'busy', text: 'Checking for updates…' }
      : status === 'none'
        ? { tone: 'ok', text: 'Up to date' }
        : status === 'available'
          ? { tone: 'new', text: `Version ${newVersion} is available` }
          : status === 'downloading'
            ? { tone: 'busy', text: `Downloading ${newVersion}${progress !== null ? ` · ${Math.round(progress * 100)}%` : '…'}` }
            : status === 'installing'
              ? { tone: 'busy', text: `Installing ${newVersion}; FilePilot will restart` }
              : status === 'error'
                ? { tone: 'warn', text: "Couldn't check for updates" }
                : { tone: 'plain', text: lastChecked ? `Checked ${ago(lastChecked)}` : 'Not checked yet' };

  return (
    <section className="relative overflow-hidden rounded-2xl border border-border bg-surface-1 px-7 py-7 animate-fade-in">
      {/* A soft brand glow behind the mark */}
      <div
        aria-hidden
        className="pointer-events-none absolute -top-24 -left-16 w-72 h-72 rounded-full opacity-60"
        style={{ background: 'radial-gradient(circle, rgba(0,184,87,0.18), transparent 65%)' }}
      />
      <div className="relative flex flex-col sm:flex-row sm:items-center gap-6">
        <div className="shrink-0 w-20 h-20 rounded-2xl bg-surface-2 border border-border flex items-center justify-center shadow-sm">
          <BrandMark size={52} introOnMount busy={status === 'downloading'} />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="text-[22px] leading-tight font-bold text-text-primary tracking-tight">FilePilot</h3>
          <p className="text-[12px] text-text-muted mt-0.5">
            Made by{' '}
            <button
              type="button"
              onClick={() => open('https://github.com/abhibagul')}
              className="text-text-primary font-semibold hover:text-brand-500 bg-transparent border-none p-0 cursor-pointer"
            >
              Abhishek Bagul
            </button>
          </p>
          <p className="text-[13px] text-text-secondary mt-2">Your servers and cloud storage, as easy to work with as the files on your computer.</p>
          <p className="text-[11.5px] text-text-muted mt-2 leading-relaxed">{PROTOCOLS.join(' · ')}</p>
        </div>
      </div>

      <div className="relative mt-6 pt-5 border-t border-border flex flex-wrap items-center gap-x-3 gap-y-2.5">
        <span className="inline-flex items-center h-7 px-2.5 rounded-md bg-surface-2 border border-border text-[12px] font-semibold text-text-primary tabular-nums">
          Version {version}
          {debug && <span className="ml-1.5 text-[10.5px] font-medium text-amber-500">dev</span>}
        </span>
        <span
          className={`inline-flex items-center gap-1.5 text-[12px] ${
            state.tone === 'ok' ? 'text-brand-500' : state.tone === 'new' ? 'text-brand-500 font-semibold' : state.tone === 'warn' ? 'text-amber-500' : 'text-text-muted'
          }`}
          title={status === 'error' && error ? error : undefined}
        >
          {state.tone === 'ok' && <CheckCircle2 size={14} />}
          {state.tone === 'new' && <Sparkles size={14} />}
          {state.tone === 'busy' && <Loader2 size={14} className="animate-spin" />}
          {state.tone === 'warn' && <AlertTriangle size={14} />}
          {state.text}
        </span>
        <button
          type="button"
          onClick={() => open(`${REPO}/releases/tag/app-v${version}`)}
          className="inline-flex items-center gap-0.5 text-[12px] text-text-secondary hover:text-text-primary bg-transparent border-none p-0 cursor-pointer"
        >
          What's new in {version} <ArrowUpRight size={12} />
        </button>

        <div className="flex items-center gap-3 ml-auto">
          <label className="flex items-center gap-1.5 text-[11.5px] text-text-muted cursor-pointer" title="Look for a new version now and then">
            <input type="checkbox" checked={autoCheck} onChange={(e) => void setAutoCheck(e.target.checked)} className="accent-[var(--color-brand-500)]" />
            Automatically
          </label>
          {status === 'available' ? (
            <button
              type="button"
              onClick={() => void install()}
              className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-brand-600 hover:bg-brand-500 text-white text-[12px] font-semibold border-none cursor-pointer"
            >
              <Download size={13} /> Install {newVersion} and restart
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void checkNow()}
              className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-surface-2 hover:bg-surface-hover border border-border text-text-primary text-[12px] font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-default"
            >
              <RefreshCw size={13} className={status === 'checking' ? 'animate-spin' : ''} /> Check for updates
            </button>
          )}
        </div>
      </div>
      {status === 'error' && error && <p className="relative mt-2 text-[11.5px] text-text-muted break-words">{error}</p>}
      <p className="relative mt-3 text-[11px] text-text-muted">Updates come from the project's GitHub releases and are installed only if they carry its signature.</p>
    </section>
  );
}

function Section({ title, delay, children }: { title: string; delay: number; children: ReactNode }) {
  return (
    <section className="space-y-2.5 animate-fade-in" style={{ animationDelay: `${delay}ms` }}>
      <h4 className="text-[12.5px] font-semibold text-text-primary">{title}</h4>
      {children}
    </section>
  );
}

function Row({ label, value, mono, hint, onCopy, action }: { label: string; value: string; mono?: boolean; hint?: string; onCopy?: () => void; action?: ReactNode }) {
  return (
    <div className="group flex items-center gap-3 px-4 py-2.5 min-h-[42px]">
      <span className="w-24 shrink-0 text-[12px] text-text-muted">
        {label}
        {hint && <span className="block text-[10.5px]">{hint}</span>}
      </span>
      <span className={`flex-1 min-w-0 truncate text-[12px] text-text-primary ${mono ? 'font-mono text-[11.5px]' : ''}`} title={value}>
        {value}
      </span>
      {onCopy && (
        <button
          type="button"
          onClick={onCopy}
          title={`Copy ${label.toLowerCase()}`}
          aria-label={`Copy ${label.toLowerCase()}`}
          className="w-6 h-6 rounded-md inline-flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover bg-transparent border-none cursor-pointer opacity-0 group-hover:opacity-100 focus:opacity-100"
        >
          <Copy size={12} />
        </button>
      )}
      {action}
    </div>
  );
}

function SmallButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="shrink-0 inline-flex items-center gap-1 h-6 px-2 rounded-md text-[11.5px] font-medium bg-transparent border border-border text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer"
    >
      {children}
    </button>
  );
}

/** Copy the version, system and recent log lines, for a problem report. */
function Diagnostics() {
  const toast = useToastStore((s) => s.addToast);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const report = await invoke<string>('get_diagnostics');
      await navigator.clipboard.writeText(report);
      toast('Diagnostics copied: paste them into your report.', 'success');
    } catch (e) {
      toast(`Could not collect diagnostics: ${e}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex items-start gap-3 rounded-xl border border-border bg-surface-1 px-4 py-3">
      <div className="flex-1 min-w-0">
        <p className="text-[12px] font-medium text-text-primary">Diagnostics for a problem report</p>
        <p className="text-[11.5px] text-text-muted mt-0.5 leading-relaxed">
          Version, system and the latest log lines. Passwords and tokens are hidden; server names and file paths are not, so read it before
          posting it publicly.
        </p>
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={() => void run()}
        className="shrink-0 inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-surface-2 hover:bg-surface-hover border border-border text-text-primary text-[12px] font-semibold cursor-pointer disabled:opacity-50"
      >
        {busy ? <Loader2 size={13} className="animate-spin" /> : <Clipboard size={13} />} Copy
      </button>
    </div>
  );
}

function LinkTile({ icon, title, detail, onClick }: { icon: ReactNode; title: string; detail: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex items-start gap-3 text-left rounded-xl border border-border bg-surface-1 hover:bg-surface-hover hover:border-brand-500/40 px-4 py-3 cursor-pointer transition-[background-color,border-color,translate] hover:-translate-y-px"
    >
      <span className="w-8 h-8 shrink-0 rounded-lg bg-brand-500/10 text-brand-500 inline-flex items-center justify-center">{icon}</span>
      <span className="flex-1 min-w-0">
        <span className="flex items-center gap-1 text-[12.5px] font-semibold text-text-primary">
          {title}
          <ArrowUpRight size={12} className="text-text-muted opacity-0 group-hover:opacity-100 transition-opacity" />
        </span>
        <span className="block text-[11.5px] text-text-muted mt-0.5">{detail}</span>
      </span>
    </button>
  );
}

const CREDITS: { name: string; what: string; url: string }[] = [
  { name: 'Tauri', what: 'The app shell: windows, menus and the safe bridge between the window and the Rust core.', url: 'https://tauri.app' },
  { name: 'React and TypeScript', what: 'Everything you see and click.', url: 'https://react.dev' },
  { name: 'russh and russh-sftp', what: 'SSH, SFTP and the terminal sessions.', url: 'https://github.com/Eugeny/russh' },
  { name: 'suppaftp', what: 'FTP and FTPS.', url: 'https://github.com/veeso/suppaftp' },
  { name: 'Apache OpenDAL', what: 'S3, cloud drives and the other object stores.', url: 'https://opendal.apache.org' },
  { name: 'SQLite and sqlx', what: 'Saved connections, jobs and settings.', url: 'https://github.com/launchbadge/sqlx' },
  { name: 'Tokio', what: 'Many transfers at once without waiting on each other.', url: 'https://tokio.rs' },
  { name: 'xterm.js', what: 'The SSH terminal.', url: 'https://xtermjs.org' },
  { name: 'Monaco Editor', what: 'The code editor for files on your servers.', url: 'https://microsoft.github.io/monaco-editor/' },
  { name: 'zustand', what: 'The app’s state.', url: 'https://github.com/pmndrs/zustand' },
  { name: 'TanStack Virtual', what: 'Folders with thousands of files that still scroll smoothly.', url: 'https://tanstack.com/virtual' },
  { name: 'Tailwind CSS', what: 'The styling.', url: 'https://tailwindcss.com' },
  { name: 'Lucide', what: 'The icons.', url: 'https://lucide.dev' },
  { name: 'Vite', what: 'Builds the app’s interface.', url: 'https://vite.dev' },
];

export function CreditsTab() {
  return (
    <div className="text-left">
      <div className="max-w-2xl mx-auto space-y-5 py-1">
        <div className="animate-fade-in">
          <h3 className="text-[15px] font-semibold text-text-primary flex items-center gap-2">
            <Heart size={15} className="text-rose-500 fill-current" /> Built with open source
          </h3>
          <p className="text-[12.5px] text-text-secondary mt-1 leading-relaxed">
            FilePilot stands on the work of many people who share their code. Thank you to these projects, and to the many smaller ones they build on.
          </p>
        </div>
        <div className="rounded-xl border border-border bg-surface-1 divide-y divide-border overflow-hidden animate-fade-in" style={{ animationDelay: '80ms' }}>
          {CREDITS.map((c) => (
            <button
              key={c.name}
              type="button"
              onClick={() => open(c.url)}
              className="group w-full flex items-center gap-3 px-4 py-2.5 text-left bg-transparent border-none hover:bg-surface-hover cursor-pointer"
            >
              <span className="w-44 shrink-0 text-[12.5px] font-medium text-text-primary">{c.name}</span>
              <span className="flex-1 min-w-0 text-[12px] text-text-muted">{c.what}</span>
              <ArrowUpRight size={12} className="shrink-0 text-text-muted opacity-0 group-hover:opacity-100" />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
