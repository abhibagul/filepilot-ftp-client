/**
 * Changes on servers as plugins see them: each file's path, whether it is a
 * folder, its connection, the connection's website and the file's web address.
 */
import { useConnectionStore } from '../stores/connectionStore';
import { useTransferStore } from '../stores/transferStore';
import { isProduction, webUrlFor } from './connectionMeta';

export type ChangeKind = 'upload' | 'delete' | 'rename' | 'restore';

export interface ChangedFile {
  name: string;
  path: string;
  isDir: boolean;
  url: string | null;
  connection: { id: string | null; name: string; website: { url: string; root: string } | null; production: boolean };
  change: ChangeKind;
  /** A rename's old path, and its old web address. */
  from?: string;
  fromUrl?: string | null;
}
/** What onUpload gets (kept for plugins written for it). */
export type UploadedFile = Omit<ChangedFile, 'change' | 'from' | 'fromUrl'>;

export interface Pending {
  connectionId: string;
  path: string;
  change: ChangeKind;
  /** Known folder; else looked up in the folder transfer reports by transferId. */
  isDir?: boolean;
  transferId?: string;
  from?: string;
}

/** The changes as plugins get them (the connection's website and the file's address), each once. */
export function describeChanges(items: Pending[]): ChangedFile[] {
  const cs = useConnectionStore.getState();
  const reports = useTransferStore.getState().reports;
  const seen = new Set<string>();
  const out: ChangedFile[] = [];
  for (const it of items) {
    const key = `${it.change}\n${it.connectionId}\n${it.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const session = cs.sessions[it.connectionId];
    const profile = cs.profiles.find((p) => p.id === session?.profileId);
    const url = profile?.options?.ui_web_url?.trim();
    const website = url && /^https?:\/\//i.test(url) ? { url, root: profile?.options?.ui_web_root?.trim() || '/' } : null;
    out.push({
      name: it.path.split('/').filter(Boolean).pop() ?? it.path,
      path: it.path,
      isDir: it.isDir ?? (it.transferId ? !!reports[it.transferId] : false),
      url: profile ? webUrlFor(profile, it.path) : null,
      connection: { id: profile?.id ?? null, name: profile?.name ?? session?.info.host ?? it.connectionId, website, production: !!(profile && isProduction(profile)) },
      change: it.change,
      ...(it.from ? { from: it.from, fromUrl: profile ? webUrlFor(profile, it.from) : null } : {}),
    });
  }
  return out;
}

/** Uploads only, as onUpload got them before onChange existed. */
export function describeUploads(items: Pending[]): UploadedFile[] {
  return describeChanges(items.filter((i) => i.change === 'upload')).map(({ change: _c, from: _f, fromUrl: _u, ...rest }) => rest);
}
