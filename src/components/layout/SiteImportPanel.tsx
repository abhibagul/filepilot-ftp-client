import { useMemo, useState } from 'react';
import { FileUp, Search, Loader2, AlertTriangle, KeyRound, CheckCircle2, Lock } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import * as api from '../../lib/tauri-api';
import { useConnectionStore } from '../../stores/connectionStore';
import { useToastStore } from '../../stores/toastStore';
import {
  decodeBytes,
  findDuplicate,
  parseImportFile,
  parseSshConfig,
  readImportFile,
  type ImportedSite,
} from '../../lib/siteImport';

/** What unlocks each program's locked passwords. */
const SECRET_LABEL: Record<string, string> = {
  FileZilla: 'FileZilla master password',
  WinSCP: 'WinSCP master password',
  SecureFX: 'SecureCRT/SecureFX configuration passphrase',
};

/** Unlock the locked passwords of `list` (with `master` when given). Sites
 *  get their password, or a lockError saying why not. */
async function unlockSites(list: ImportedSite[], master?: string): Promise<ImportedSite[]> {
  const items = list.filter((s) => s.locked && !s.password).map((s) => ({ key: s.key, locked: s.locked }));
  if (!items.length) return list;
  const results = await invoke<{ key: string; password?: string | null; error?: string | null }[]>(
    'unlock_imported_passwords',
    { items, masterPassword: master ?? null }
  ).catch(() => []);
  const byKey = new Map(results.map((r) => [r.key, r]));
  return list.map((s) => {
    const r = byKey.get(s.key);
    if (!r) return s;
    if (r.password) return { ...s, password: r.password, locked: undefined, lockError: undefined };
    return { ...s, lockError: r.error || 'unreadable' };
  });
}

const SOURCES = [
  { name: 'FileZilla', detail: 'sitemanager.xml or File → Export' },
  { name: 'WinSCP', detail: 'Registry (found automatically), WinSCP.ini or .reg export' },
  { name: 'PuTTY / KiTTY', detail: 'SSH sessions from the registry or a .reg export' },
  { name: 'Cyberduck', detail: '.duck bookmark files' },
  { name: 'SecureFX / SecureCRT', detail: 'Sessions (found automatically) or session .ini files' },
  { name: 'SSH config', detail: '~/.ssh/config hosts with their keys (found automatically)' },
  { name: 'CSV / TSV', detail: 'Header row: host, port, protocol, username, password, name, folder' },
];

/** Read a local text file in whatever encoding it uses, or null if it does
 *  not exist / cannot be read. */
async function tryRead(path: string): Promise<string | null> {
  try {
    const b64 = await api.readFileBinary('local', path);
    const raw = atob(b64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return decodeBytes(bytes);
  } catch {
    return null;
  }
}

/** Saved sites of programs installed on this computer. */
async function findInstalledSites(): Promise<{ sites: ImportedSite[]; found: string[] }> {
  const { configDir, homeDir, join } = await import('@tauri-apps/api/path');
  const config = await configDir().catch(() => '');
  const home = await homeDir().catch(() => '');
  const sites: ImportedSite[] = [];
  const found: string[] = [];
  const add = (label: string, text: string | null, fileName: string) => {
    if (!text) return;
    try {
      const r = parseImportFile(text, fileName);
      if (r.sites.length) {
        sites.push(...r.sites);
        found.push(`${label} (${r.sites.length})`);
      }
    } catch {
      // Not readable as that format: ignore.
    }
  };

  // FileZilla: %APPDATA%\FileZilla on Windows, ~/.config/filezilla elsewhere.
  for (const p of [
    config && (await join(config, 'FileZilla', 'sitemanager.xml')),
    home && (await join(home, '.config', 'filezilla', 'sitemanager.xml')),
  ]) {
    if (!p) continue;
    const text = await tryRead(p);
    if (text) {
      add('FileZilla', text, 'sitemanager.xml');
      break;
    }
  }

  // WinSCP keeps sessions in the registry unless it was set to use an INI file.
  if (config) add('WinSCP', await tryRead(await join(config, 'WinSCP.ini')), 'WinSCP.ini');
  for (const [app, label] of [
    ['winscp', 'WinSCP'],
    ['putty', 'PuTTY'],
    ['kitty', 'KiTTY'],
  ] as const) {
    const reg = await invoke<string | null>('export_registry_sessions', { app }).catch(() => null);
    add(label, reg, `${app}.reg`);
  }

  // Cyberduck bookmarks (one file per bookmark).
  const bookmarkDirs = [
    config && (await join(config, 'Cyberduck', 'Bookmarks')),
    home && (await join(home, 'Library', 'Group Containers', 'G69SCX94XU.duck', 'Library', 'Application Support', 'duck', 'Bookmarks')),
  ];
  for (const dir of bookmarkDirs) {
    if (!dir) continue;
    try {
      const listing = await api.listLocalDirectory(dir);
      const before = sites.length;
      for (const e of listing.entries.filter((e) => e.name.toLowerCase().endsWith('.duck'))) {
        const text = await tryRead(e.path);
        if (text) {
          try {
            sites.push(...parseImportFile(text, e.name).sites);
          } catch {
            /* skip unreadable bookmark */
          }
        }
      }
      if (sites.length > before) found.push(`Cyberduck (${sites.length - before})`);
    } catch {
      // No bookmarks folder.
    }
  }
  // OpenSSH client config: every named Host.
  if (home) {
    const text = await tryRead(await join(home, '.ssh', 'config'));
    if (text) {
      const found2 = parseSshConfig(text, home);
      if (found2.length) {
        sites.push(...found2);
        found.push(`SSH config (${found2.length})`);
      }
    }
  }

  // SecureFX / SecureCRT: one .ini per session, sub-folders are groups.
  const vandykeDirs = [
    config && (await join(config, 'VanDyke', 'Config', 'Sessions')),
    home && (await join(home, 'Library', 'Application Support', 'VanDyke', 'SecureFX', 'Config', 'Sessions')),
    home && (await join(home, '.vandyke', 'SecureFX', 'Config', 'Sessions')),
  ];
  const before = sites.length;
  const walkVandyke = async (dir: string, folder: string[], depth: number) => {
    let listing;
    try {
      listing = await api.listLocalDirectory(dir);
    } catch {
      return; // no such folder
    }
    for (const e of listing.entries) {
      if (e.entry_type === 'directory') {
        if (depth < 4) await walkVandyke(e.path, [...folder, e.name], depth + 1);
        continue;
      }
      if (!/\.ini$/i.test(e.name) || /^(__FolderData__|Default)\.ini$/i.test(e.name)) continue;
      const text = await tryRead(e.path);
      if (!text) continue;
      try {
        for (const s of parseImportFile(text, e.name).sites) {
          sites.push(folder.length ? { ...s, folder: folder.join('/') } : s);
        }
      } catch {
        /* not a session file */
      }
    }
  };
  for (const dir of vandykeDirs) {
    if (dir) await walkVandyke(dir, [], 0);
    if (sites.length > before) break;
  }
  if (sites.length > before) found.push(`SecureFX (${sites.length - before})`);

  return { sites, found };
}

export function SiteImportPanel() {
  const profiles = useConnectionStore((s) => s.profiles);
  const [sites, setSites] = useState<ImportedSite[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState<'scan' | 'files' | 'import' | null>(null);
  const [lastResult, setLastResult] = useState<string | null>(null);
  const [masters, setMasters] = useState<Record<string, string>>({});
  const [unlocking, setUnlocking] = useState<string | null>(null);
  const [unlockMsg, setUnlockMsg] = useState<Record<string, string>>({});

  const duplicates = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of sites) {
      const d = findDuplicate(s, profiles);
      if (d) m.set(s.key, d.name);
    }
    return m;
  }, [sites, profiles]);

  /** Show parsed sites: everything importable and new is ticked. Passwords
   *  that need no master password (SecureFX, Cyberduck) are unlocked now. */
  const showSites = async (found: ImportedSite[], errs: string[]) => {
    setErrors(errs);
    setLastResult(null);
    setUnlockMsg({});
    setSelected(new Set(found.filter((s) => !s.unsupported && !findDuplicate(s, profiles)).map((s) => s.key)));
    setSites(found);
    if (found.some((s) => s.locked)) setSites(await unlockSites(found));
  };

  /** Sources whose passwords wait for a master password. */
  const waiting = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of sites) {
      if (s.locked && (s.lockError === 'needs_master_password' || s.lockError === 'wrong_master_password')) {
        m.set(s.source, (m.get(s.source) || 0) + 1);
      }
    }
    return m;
  }, [sites]);

  const unlockSource = async (source: string) => {
    const master = masters[source] || '';
    if (!master) return;
    setUnlocking(source);
    try {
      const mine = sites.filter((s) => s.source === source && s.locked);
      const done = await unlockSites(mine, master);
      const byKey = new Map(done.map((s) => [s.key, s]));
      setSites((prev) => prev.map((s) => byKey.get(s.key) || s));
      const opened = done.filter((s) => s.password).length;
      setUnlockMsg((m) => ({
        ...m,
        [source]: opened
          ? `Unlocked ${opened} password${opened !== 1 ? 's' : ''}.`
          : `That ${SECRET_LABEL[source] || 'master password'} did not unlock them.`,
      }));
      if (opened) setMasters((m) => ({ ...m, [source]: '' }));
    } finally {
      setUnlocking(null);
    }
  };

  const scanInstalled = async () => {
    setBusy('scan');
    try {
      const { sites: found, found: labels } = await findInstalledSites();
      await showSites(found, found.length ? [] : ['No saved sites of FileZilla, WinSCP, PuTTY, KiTTY, Cyberduck, SecureFX or SSH config were found on this computer.']);
      if (labels.length) setLastResult(`Found: ${labels.join(', ')}`);
    } finally {
      setBusy(null);
    }
  };

  const chooseFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy('files');
    const found: ImportedSite[] = [];
    const errs: string[] = [];
    for (const file of Array.from(files)) {
      try {
        const text = await readImportFile(file);
        const r = parseImportFile(text, file.name);
        if (r.sites.length === 0) errs.push(`${file.name}: no sites found.`);
        found.push(...r.sites);
      } catch (e) {
        errs.push(e instanceof Error ? e.message : String(e));
      }
    }
    await showSites(found, errs);
    setBusy(null);
  };

  const toggle = (key: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const importSelected = async () => {
    const chosen = sites.filter((s) => selected.has(s.key) && s.protocol);
    if (!chosen.length) return;
    setBusy('import');
    let ok = 0;
    const failed: string[] = [];
    const keyNotes: string[] = [];
    for (const s of chosen) {
      const options = { ...s.options };
      if (s.keyFile) {
        const key = await tryRead(s.keyFile);
        if (key && !key.startsWith('PuTTY-User-Key-File')) options.private_key = key;
        else keyNotes.push(`${s.name}: key file ${s.keyFile} ${key ? 'is in PuTTY format' : 'could not be read'}`);
      }
      try {
        // The password goes to the OS keychain (separate argument).
        await api.saveProfile(
          {
            id: crypto.randomUUID(),
            name: s.name,
            protocol: s.protocol!,
            host: s.host,
            port: s.port,
            username: s.username,
            options,
            folder: s.folder,
            tags: [`imported:${s.source.toLowerCase()}`],
          },
          s.password
        );
        ok++;
      } catch (e) {
        failed.push(`${s.name}: ${e}`);
      }
    }
    await useConnectionStore.getState().loadProfiles();
    setBusy(null);
    const imported = new Set(chosen.map((s) => s.key));
    setSites((prev) => prev.filter((s) => !imported.has(s.key)));
    setSelected(new Set());
    setErrors([...failed, ...keyNotes]);
    setLastResult(`Imported ${ok} site${ok !== 1 ? 's' : ''}.`);
    useToastStore.getState().addToast(`Imported ${ok} site${ok !== 1 ? 's' : ''}.`, failed.length ? 'warning' : 'success');
  };

  const importable = sites.filter((s) => !s.unsupported);
  const selectedCount = sites.filter((s) => selected.has(s.key)).length;

  return (
    <div className="space-y-4 text-left">
      <p className="text-xs text-text-secondary leading-relaxed">
        Bring your saved sites over from another client. Nothing is saved until you review the list and choose
        <b> Import</b>. Passwords are stored in the system keychain. Sites imported without a password ask for it
        the first time you connect.
      </p>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={scanInstalled}
          disabled={busy !== null}
          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-brand-500 hover:bg-brand-400 text-white text-xs font-semibold border-none cursor-pointer disabled:opacity-50"
        >
          {busy === 'scan' ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
          Find sites from installed programs
        </button>
        <label className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-border bg-surface-1 hover:bg-surface-hover text-text-primary text-xs font-medium cursor-pointer">
          {busy === 'files' ? <Loader2 size={13} className="animate-spin" /> : <FileUp size={13} />}
          Choose export files…
          <input
            type="file"
            multiple
            className="hidden"
            disabled={busy !== null}
            onChange={(e) => {
              chooseFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </label>
      </div>

      {lastResult && (
        <div className="flex items-center gap-1.5 text-xs text-accent-green">
          <CheckCircle2 size={13} /> {lastResult}
        </div>
      )}
      {errors.length > 0 && (
        <ul className="space-y-1 text-xs text-accent-amber">
          {errors.map((e, i) => (
            <li key={i} className="flex gap-1.5">
              <AlertTriangle size={13} className="shrink-0 mt-0.5" />
              <span>{e}</span>
            </li>
          ))}
        </ul>
      )}

      {Array.from(waiting.entries()).map(([source, count]) => (
        <form
          key={source}
          onSubmit={(e) => {
            e.preventDefault();
            unlockSource(source);
          }}
          className="rounded-lg border border-accent-amber/40 bg-accent-amber/5 p-3 space-y-2"
        >
          <div className="flex items-start gap-2 text-xs text-text-primary">
            <Lock size={13} className="text-accent-amber shrink-0 mt-0.5" />
            <span>
              {count} {source} password{count !== 1 ? 's are' : ' is'} locked with your <b>{SECRET_LABEL[source] || 'master password'}</b>.
              Enter it to bring {count !== 1 ? 'them' : 'it'} along, or import without and FilePilot asks when you connect.
            </span>
          </div>
          <div className="flex gap-2">
            <input
              type="password"
              autoComplete="off"
              value={masters[source] || ''}
              onChange={(e) => setMasters((m) => ({ ...m, [source]: e.target.value }))}
              placeholder={SECRET_LABEL[source] || 'Master password'}
              aria-label={SECRET_LABEL[source] || 'Master password'}
              className="flex-1 h-8 px-2 rounded-md border border-border bg-surface-1 text-xs text-text-primary focus:outline-none focus:border-brand-500"
            />
            <button
              type="submit"
              disabled={!masters[source] || unlocking !== null}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-brand-500 hover:bg-brand-400 text-white text-xs font-semibold border-none cursor-pointer disabled:opacity-50"
            >
              {unlocking === source ? <Loader2 size={13} className="animate-spin" /> : <KeyRound size={13} />}
              Unlock
            </button>
          </div>
          {unlockMsg[source] && <div className="text-[11px] text-text-secondary">{unlockMsg[source]}</div>}
          <div className="text-[11px] text-text-muted">The master password is only used here to unlock the passwords; FilePilot does not keep it.</div>
        </form>
      ))}
      {Object.entries(unlockMsg)
        .filter(([source]) => !waiting.has(source))
        .map(([source, msg]) => (
          <div key={source} className="flex items-center gap-1.5 text-xs text-accent-green">
            <CheckCircle2 size={13} /> {source}: {msg}
          </div>
        ))}

      {sites.length > 0 && (
        <div className="rounded-lg border border-border overflow-hidden">
          <div className="flex items-center justify-between gap-2 px-3 py-2 bg-surface-2 border-b border-border text-xs">
            <span className="text-text-secondary">
              {sites.length} site{sites.length !== 1 ? 's' : ''} found · {selectedCount} selected
            </span>
            <span className="flex gap-3">
              <button
                type="button"
                className="text-brand-400 hover:underline bg-transparent border-none cursor-pointer"
                onClick={() => setSelected(new Set(importable.map((s) => s.key)))}
              >
                Select all
              </button>
              <button
                type="button"
                className="text-text-secondary hover:underline bg-transparent border-none cursor-pointer"
                onClick={() => setSelected(new Set())}
              >
                None
              </button>
            </span>
          </div>
          <ul className="max-h-72 overflow-y-auto divide-y divide-border">
            {sites.map((s) => {
              const dup = duplicates.get(s.key);
              return (
                <li key={s.key} className={`flex gap-2.5 px-3 py-2 text-xs ${s.unsupported ? 'opacity-55' : ''}`}>
                  <input
                    type="checkbox"
                    className="mt-0.5 accent-[#00b857]"
                    checked={selected.has(s.key)}
                    disabled={!!s.unsupported}
                    onChange={() => toggle(s.key)}
                    aria-label={`Import ${s.name}`}
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium text-text-primary truncate">
                        {s.folder ? <span className="text-text-muted">{s.folder} / </span> : null}
                        {s.name}
                      </span>
                      <span className="px-1.5 rounded bg-surface-3 text-[11px] text-text-secondary uppercase">
                        {s.protocol ?? 'n/a'}
                      </span>
                      <span className="text-[11px] text-text-muted">{s.source}</span>
                      {s.password && (
                        <span className="inline-flex items-center gap-0.5 text-[11px] text-accent-green" title="Password included">
                          <KeyRound size={11} /> password
                        </span>
                      )}
                      {!s.password && s.locked && (
                        <span
                          className="inline-flex items-center gap-0.5 text-[11px] text-accent-amber"
                          title={
                            s.lockError === 'not_found'
                              ? 'No saved password was found for it'
                              : s.lockError === 'unreadable'
                                ? 'The saved password could not be read'
                                : 'Locked with a master password'
                          }
                        >
                          <Lock size={11} />
                          {s.lockError === 'not_found' ? 'no saved password' : s.lockError === 'unreadable' ? 'unreadable' : 'locked'}
                        </span>
                      )}
                      {dup && <span className="text-[11px] text-accent-amber">already saved as “{dup}”</span>}
                    </div>
                    <div className="text-[11px] text-text-muted truncate">
                      {s.username ? `${s.username}@` : ''}
                      {s.host}
                      {s.port ? `:${s.port}` : ''}
                    </div>
                    {s.unsupported && <div className="text-[11px] text-accent-red">{s.unsupported}</div>}
                    {s.notes.map((n, i) => (
                      <div key={i} className="text-[11px] text-text-secondary">
                        {n}
                      </div>
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="flex justify-end px-3 py-2 bg-surface-2 border-t border-border">
            <button
              type="button"
              onClick={importSelected}
              disabled={busy !== null || selectedCount === 0}
              className="inline-flex items-center gap-1.5 h-8 px-4 rounded-md bg-brand-500 hover:bg-brand-400 text-white text-xs font-semibold border-none cursor-pointer disabled:opacity-50"
            >
              {busy === 'import' && <Loader2 size={13} className="animate-spin" />}
              Import {selectedCount} site{selectedCount !== 1 ? 's' : ''}
            </button>
          </div>
        </div>
      )}

      <div>
        <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-text-muted">Supported</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1">
          {SOURCES.map((s) => (
            <div key={s.name} className="text-xs">
              <span className="font-medium text-text-primary">{s.name}</span>
              <span className="text-text-muted"> — {s.detail}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

