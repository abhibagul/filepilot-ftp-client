/**
 * What a tab shows when hovered: a card with what it is and where it is.
 *
 * A place: which server (protocol, user, address), whether it is connected,
 * the folder in each pane, and the files going up or down on it. A tool: what kind it is, what it does and how it is doing.
 */
import React from 'react';
import { ArrowDown, ArrowLeftRight, ArrowUp, ShieldAlert } from 'lucide-react';
import type { TransferProgress } from '../../types/transfer';
import { formatBytes, formatSpeed } from '../../lib/formatters';
import { baseName } from '../../lib/places';
import type { FileSystemTab } from '../../stores/fileSystemStore';
import type { ConnectionProfile } from '../../types/connection';
import { useConnectionStore } from '../../stores/connectionStore';
import { useWorkflowStore } from '../../stores/workflowStore';
import { usePluginStore } from '../../stores/pluginStore';
import { usePluginCatalogStore } from '../../stores/pluginCatalogStore';
import { makeNames } from '../../lib/workflows/engine';
import { describeTrigger } from '../../lib/workflows/triggers';

export const CARD_WIDTH = 340;

const PROTOCOL_NAMES: Record<string, string> = {
  sftp: 'SFTP',
  ftp: 'FTP',
  ftps: 'FTPS',
  webdav: 'WebDAV',
  s3: 'S3',
  oss: 'Alibaba OSS',
  cos: 'Tencent COS',
  obs: 'Huawei OBS',
  gcs: 'Google Cloud Storage',
  azureblob: 'Azure Blob',
  googledrive: 'Google Drive',
  dropbox: 'Dropbox',
  onedrive: 'OneDrive',
};

/** "SFTP", "Google Drive", or the provider's own name. */
export function protocolName(profile: ConnectionProfile, displayName?: string): string {
  return displayName || PROTOCOL_NAMES[String(profile.protocol).toLowerCase()] || String(profile.protocol).toUpperCase();
}

/** "deploy@86.38.243.53:2222": who and where (no port when it is not set). */
export function addressOf(profile: ConnectionProfile): string {
  const host = profile.host?.trim();
  if (!host) return '';
  return `${profile.username ? `${profile.username}@` : ''}${host}${profile.port ? `:${profile.port}` : ''}`;
}

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

const Kbd: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <kbd className="inline-flex items-center h-[17px] px-1.5 rounded border border-border-hover bg-surface-2 font-sans text-[10px] font-semibold text-text-secondary">{children}</kbd>
);

const Row: React.FC<{ label: string; children: React.ReactNode; mono?: boolean }> = ({ label, children, mono }) => (
  <div className="flex items-baseline gap-3 min-w-0">
    <span className="w-[74px] shrink-0 text-[11px] text-text-muted">{label}</span>
    <span className={`flex-1 min-w-0 truncate text-[11.5px] text-text-primary ${mono ? 'font-mono text-[11px]' : ''}`}>{children}</span>
  </div>
);

const Shell: React.FC<{ left: number; top: number; children: React.ReactNode }> = ({ left, top, children }) => (
  <div
    role="tooltip"
    className="fixed z-[80] rounded-xl border border-border-hover bg-surface-1 shadow-[0_18px_50px_rgba(0,0,0,0.45)] overflow-hidden text-xs pointer-events-none animate-fade-in"
    style={{ left, top, width: CARD_WIDTH }}
  >
    {children}
  </div>
);

const Header: React.FC<{ icon: React.ReactNode; tint: string; title: string; sub?: string; badge?: React.ReactNode }> = ({ icon, tint, title, sub, badge }) => (
  <div className="flex items-center gap-3 px-3.5 pt-3 pb-2.5">
    <span className="w-9 h-9 shrink-0 rounded-lg flex items-center justify-center" style={{ background: `${tint}1f`, color: tint }}>
      {icon}
    </span>
    <div className="flex-1 min-w-0">
      <div className="flex items-center gap-2 min-w-0">
        <span className="font-semibold text-[13px] text-text-primary truncate">{title}</span>
        {badge}
      </div>
      {sub && <div className="mt-0.5 text-[11px] text-text-secondary truncate">{sub}</div>}
    </div>
  </div>
);

const Footer: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="flex items-center flex-wrap gap-x-3 gap-y-1 px-3.5 py-2 border-t border-border bg-surface-0/40 text-[10.5px] text-text-muted">{children}</div>
);

// ── Places ─────────────────────────────────────────────────────────────

export interface PlaceCardProps {
  tab: FileSystemTab;
  title: string;
  icon: React.ReactNode;
  profile?: ConnectionProfile;
  production: boolean;
  accent?: string;
  /** The tab in front (its files are on screen already). */
  front: boolean;
  down: boolean;
  share: { percent: number; count: number } | null;
  /** Its transfers going on or waiting, running ones first. */
  transfers: TransferProgress[];
  /** Its Alt+number, if it has one. */
  number: number | null;
  left: number;
  top: number;
}

export function PlaceCard({ tab, title, icon, profile, production, accent, front, down, share, transfers, number, left, top }: PlaceCardProps) {
  const sessions = useConnectionStore((s) => s.sessions);
  const profiles = useConnectionStore((s) => s.profiles);
  const remote = !!tab.connectionId || down;
  const info = tab.connectionId ? sessions[tab.connectionId]?.info : undefined;
  const nameOf = (conn: string | null) => {
    const id = conn ? sessions[conn]?.profileId : null;
    return (id && profiles.find((p) => p.id === id)?.name) || 'a server';
  };
  const tint = production ? '#ef4444' : accent || (remote ? 'var(--color-brand-500)' : 'var(--color-text-secondary)');

  const sub = profile ? [protocolName(profile, info?.display_name), addressOf(profile)].filter(Boolean).join(' · ') : tab.leftConnectionId ? `${nameOf(tab.leftConnectionId)} on the left` : 'Files on this computer';

  const status = down
    ? { dot: 'bg-text-muted', text: 'Disconnected', note: 'click to reconnect' }
    : tab.connectionId
      ? { dot: 'bg-brand-500', text: 'Connected', note: production ? 'changes here ask you first' : '' }
      : null;

  // The folders, by pane: the server's on the right; the left is this computer or another server.
  const serverFolder = tab.connectionId ? tab.remotePath || '/' : down ? tab.remotePath || '' : '';
  const leftWhere = tab.leftConnectionId ? nameOf(tab.leftConnectionId) : 'This computer';

  const shown = transfers.slice(0, 5);

  return (
    <Shell left={left} top={top}>
      <Header
        icon={icon}
        tint={tint}
        title={title}
        sub={sub}
        badge={
          production && (
            <span className="shrink-0 inline-flex items-center gap-1 h-[18px] px-1.5 rounded-full bg-accent-red/15 text-accent-red text-[10px] font-bold uppercase tracking-wide">
              <ShieldAlert size={10} /> Production
            </span>
          )
        }
      />
      <div className="px-3.5 pb-3 flex flex-col gap-1.5">
        {status && (
          <div className="flex items-center gap-2 text-[11.5px]">
            <span className={`w-2 h-2 rounded-full shrink-0 ${status.dot}`} />
            <span className={`font-semibold ${down ? 'text-text-secondary' : 'text-brand-500'}`}>{status.text}</span>
            {status.note && <span className="text-text-muted truncate">· {status.note}</span>}
          </div>
        )}
        {share && (
          <div className="flex items-center gap-2 text-[11.5px]">
            <ArrowLeftRight size={11} className="text-brand-500 shrink-0" />
            <span className="text-text-primary">
              {share.count} transfer{share.count === 1 ? '' : 's'}
            </span>
            <span className="flex-1 h-1 rounded-full bg-border overflow-hidden">
              <span className="block h-full bg-brand-500" style={{ width: `${Math.max(4, share.percent)}%` }} />
            </span>
            <span className="text-text-muted tabular-nums">{share.percent}%</span>
          </div>
        )}
        <div className="mt-1 flex flex-col gap-1">
          {serverFolder && (
            <Row label="Server folder" mono>
              {serverFolder}
            </Row>
          )}
          <Row label={remote ? 'Left pane' : 'Folder'} mono={!remote}>
            {remote ? (
              <>
                {leftWhere} <span className="font-mono text-[11px] text-text-secondary">{tab.localPath}</span>
              </>
            ) : (
              tab.localPath || '—'
            )}
          </Row>
        </div>
      </div>

      {/* What is going up or down on it now. */}
      {shown.length > 0 && (
        <div className="border-t border-border py-1.5">
          {shown.map((t) => (
            <TransferRow key={t.id} t={t} />
          ))}
          {transfers.length > shown.length && <div className="px-3.5 pt-0.5 text-[11px] text-text-muted">and {transfers.length - shown.length} more</div>}
        </div>
      )}

      <Footer>
        {front ? <span className="text-text-secondary font-semibold">You are here</span> : <span>Click to switch</span>}
        {number && (
          <span className="inline-flex items-center gap-1">
            <Kbd>Alt</Kbd>+<Kbd>{number}</Kbd>
          </span>
        )}
        <span>Drop files to copy them here</span>
        {!front && (
          <span className="inline-flex items-center gap-1">
            <Kbd>Alt</Kbd>+click: other pane
          </span>
        )}
      </Footer>
    </Shell>
  );
}

function TransferRow({ t }: { t: TransferProgress }) {
  const total = t.total_bytes ?? 0;
  const percent = total > 0 ? Math.min(100, Math.round((t.transferred_bytes / total) * 100)) : 0;
  const waiting = t.status === 'queued';
  const Arrow = t.is_upload ? ArrowUp : ArrowDown;
  return (
    <div className="px-3.5 py-1">
      <div className="flex items-center gap-2 text-[11.5px]">
        <Arrow size={12} className={`shrink-0 ${waiting ? 'text-text-muted' : 'text-brand-500'}`} aria-label={t.is_upload ? 'Upload' : 'Download'} />
        <span className="flex-1 min-w-0 truncate text-text-primary">{baseName(t.is_upload ? t.source_path : t.dest_path) || baseName(t.source_path)}</span>
        <span className="shrink-0 text-[11px] text-text-muted tabular-nums">{waiting ? 'Waiting' : `${percent}%`}</span>
      </div>
      <div className="mt-1 ml-5 flex items-center gap-2">
        <span className="flex-1 h-1 rounded-full bg-border overflow-hidden">
          <span className="block h-full bg-brand-500 transition-[width] duration-300" style={{ width: `${waiting ? 0 : Math.max(2, percent)}%` }} />
        </span>
        {!waiting && (
          <span className="shrink-0 text-[10.5px] text-text-muted tabular-nums">
            {total > 0 ? `${formatBytes(t.transferred_bytes)} of ${formatBytes(total)}` : formatBytes(t.transferred_bytes)}
            {t.speed_bps > 0 ? ` · ${formatSpeed(t.speed_bps)}` : ''}
          </span>
        )}
      </div>
    </div>
  );
}

// ── Tools ──────────────────────────────────────────────────────────────

const KIND: Record<string, string> = {
  'workflow-editor': 'Workflow',
  'plugin-details': 'Plugin',
  'plugin-panel': 'Plugin panel',
  'plugin-docs': 'Plugin guide',
  'macro-editor': 'Macro',
  'macro-docs': 'Guide',
  'ssh-macro-editor': 'SSH macro',
};

export interface ToolCardProps {
  tab: FileSystemTab;
  icon: React.ReactNode;
  front: boolean;
  running: boolean;
  left: number;
  top: number;
}

export function ToolCard({ tab, icon, front, running, left, top }: ToolCardProps) {
  const workflows = useWorkflowStore((s) => s.workflows);
  const runs = useWorkflowStore((s) => s.runs);
  const installed = usePluginStore((s) => s.plugins);
  const catalog = usePluginCatalogStore((s) => s.catalog);

  let sub = KIND[tab.type ?? ''] ?? 'Tool';
  let description: string | undefined;
  const rows: { label: string; value: string }[] = [];

  if (tab.type === 'workflow-editor' && tab.workflowId) {
    const wf = workflows.find((w) => w.id === tab.workflowId);
    if (wf) {
      description = wf.description;
      if (!wf.enabled) sub += ' · off';
      rows.push({ label: 'Starts', value: describeTrigger(wf.trigger, makeNames((id) => workflows.find((w) => w.id === id))) });
      rows.push({ label: 'Steps', value: wf.mode === 'code' ? 'A script' : `${wf.steps.length} step${wf.steps.length === 1 ? '' : 's'}` });
      const last = runs[wf.id]?.[0];
      if (!running) rows.push({ label: 'Last run', value: last ? `${last.message} · ${ago(last.finishedAt ?? last.startedAt)}` : 'Not run yet' });
    }
  } else if (tab.pluginId) {
    const mine = installed.find((p) => p.manifest.id === tab.pluginId);
    const listed = catalog?.find((c) => c.id === tab.pluginId);
    const name = mine?.manifest.name ?? listed?.name ?? tab.pluginId;
    if (tab.type === 'plugin-details') {
      description = mine?.manifest.description ?? listed?.description;
      const version = mine?.manifest.version ?? listed?.version;
      const author = mine?.manifest.author ?? listed?.author;
      if (author) sub += ` by ${author}`;
      rows.push({ label: 'Status', value: mine ? (mine.enabled ? 'Installed' : 'Installed, turned off') : 'Not installed' });
      if (version) rows.push({ label: 'Version', value: version });
    } else {
      sub += ` · ${name}`;
    }
  }

  return (
    <Shell left={left} top={top}>
      <Header icon={icon} tint="var(--color-brand-500)" title={tab.title} sub={sub} />
      {(description || rows.length > 0 || running) && (
        <div className="px-3.5 pb-3 flex flex-col gap-2">
          {description && <p className="m-0 text-[11.5px] leading-relaxed text-text-secondary line-clamp-3">{description}</p>}
          {running && (
            <div className="flex items-center gap-2 text-[11.5px]">
              <span className="w-2 h-2 rounded-full bg-violet-400 animate-pulse" />
              <span className="font-semibold text-violet-400">Running now</span>
            </div>
          )}
          {rows.length > 0 && (
            <div className="flex flex-col gap-1">
              {rows.map((r) => (
                <Row key={r.label} label={r.label}>
                  {r.value}
                </Row>
              ))}
            </div>
          )}
        </div>
      )}
      <Footer>
        {front ? (
          <>
            <span className="text-text-secondary font-semibold">Open over your files</span>
            <span className="inline-flex items-center gap-1">
              <Kbd>Esc</Kbd> hides it
            </span>
          </>
        ) : (
          <span>Click to open it over your files</span>
        )}
        {front ? (
          <span className="inline-flex items-center gap-1">
            <Kbd>Ctrl</Kbd>+<Kbd>W</Kbd> closes it
          </span>
        ) : (
          <span>Middle-click closes it</span>
        )}
      </Footer>
    </Shell>
  );
}
