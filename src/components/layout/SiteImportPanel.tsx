import { useMemo, useState } from 'react';
import { FileUp, Search, Loader2, AlertTriangle, KeyRound, CheckCircle2 } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import * as api from '../../lib/tauri-api';
import { useConnectionStore } from '../../stores/connectionStore';
import { useToastStore } from '../../stores/toastStore';
import {
  decodeBytes,
  findDuplicate,
  parseImportFile,
  readImportFile,
  type ImportedSite,
} from '../../lib/siteImport';

const SOURCES = [
  { name: 'FileZilla', detail: 'sitemanager.xml or File → Export' },
  { name: 'WinSCP', detail: 'Registry (found automatically), WinSCP.ini or .reg export' },
  { name: 'PuTTY / KiTTY', detail: 'SSH sessions from the registry or a .reg export' },
  { name: 'Cyberduck', detail: '.duck bookmark files' },
  { name: 'SecureFX / SecureCRT', detail: 'Session .ini files' },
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
  return { sites, found };
}

export function SiteImportPanel() {
  const profiles = useConnectionStore((s) => s.profiles);
  const [sites, setSites] = useState<ImportedSite[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState<'scan' | 'files' | 'import' | null>(null);
  const [lastResult, setLastResult] = useState<string | null>(null);

  const duplicates = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of sites) {
      const d = findDuplicate(s, profiles);
      if (d) m.set(s.key, d.name);
    }
    return m;
  }, [sites, profiles]);

  /** Show parsed sites: everything importable and new is ticked. */
  const showSites = (found: ImportedSite[], errs: string[]) => {
    setSites(found);
    setErrors(errs);
    setLastResult(null);
    setSelected(new Set(found.filter((s) => !s.unsupported && !findDuplicate(s, profiles)).map((s) => s.key)));
  };

  const scanInstalled = async () => {
    setBusy('scan');
    try {
      const { sites: found, found: labels } = await findInstalledSites();
      showSites(found, found.length ? [] : ['No saved sites of FileZilla, WinSCP, PuTTY, KiTTY or Cyberduck were found on this computer.']);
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
    showSites(found, errs);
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
        <b> Import</b>. Passwords are stored in the system keychain.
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
            accept=".xml,.ini,.reg,.duck,.plist,.csv,.tsv,.txt"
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
                        <span className="inline-flex items-center gap-0.5 text-[11px] text-text-muted" title="Password included">
                          <KeyRound size={11} /> password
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

