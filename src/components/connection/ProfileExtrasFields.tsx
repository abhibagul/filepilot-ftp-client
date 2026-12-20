import { useMemo } from 'react';
import { Star, ShieldAlert } from 'lucide-react';
import type { ConnectionProfile } from '../../types/connection';
import { useConnectionStore } from '../../stores/connectionStore';
import { FAVORITE_TAG, LABEL_COLORS } from '../../lib/connectionMeta';

/** Organising and convenience settings of a saved connection. */
export interface ProfileExtras {
  folder: string;
  favorite: boolean;
  color: string;
  production: boolean;
  startRemote: string;
  startLocal: string;
  openLast: boolean;
  webUrl: string;
  webRoot: string;
  notes: string;
  /** Permissions given to uploads, new files and new folders (empty: the server's own). */
  uploadFileMode: string;
  uploadDirMode: string;
}

export function extrasFromProfile(p?: ConnectionProfile | null): ProfileExtras {
  const o = p?.options ?? {};
  return {
    folder: p?.folder ?? '',
    favorite: (p?.tags ?? []).includes(FAVORITE_TAG),
    color: o.ui_color ?? '',
    production: o.ui_production === 'true',
    startRemote: o.ui_start_remote ?? '',
    startLocal: o.ui_start_local ?? '',
    openLast: o.ui_open_last === 'true',
    webUrl: o.ui_web_url ?? '',
    webRoot: o.ui_web_root ?? '',
    notes: o.ui_notes ?? '',
    uploadFileMode: o.upload_file_mode ?? '',
    uploadDirMode: o.upload_dir_mode ?? '',
  };
}

/** Put the settings into a profile's options (only those that are set). */
export function applyExtras(options: Record<string, string>, e: ProfileExtras): Record<string, string> {
  const set = (k: string, v: string | boolean) => {
    if (typeof v === 'boolean' ? v : v.trim()) options[k] = typeof v === 'boolean' ? 'true' : v.trim();
  };
  set('ui_color', e.color);
  set('ui_production', e.production);
  set('ui_start_remote', e.startRemote);
  set('ui_start_local', e.startLocal);
  set('ui_open_last', e.openLast);
  set('ui_web_url', e.webUrl);
  set('ui_web_root', e.webRoot);
  set('ui_notes', e.notes);
  if (/^[0-7]{3,4}$/.test(e.uploadFileMode.trim())) set('upload_file_mode', e.uploadFileMode);
  if (/^[0-7]{3,4}$/.test(e.uploadDirMode.trim())) set('upload_dir_mode', e.uploadDirMode);
  return options;
}

export function tagsWithExtras(tags: string[] | undefined, e: ProfileExtras): string[] {
  const rest = (tags ?? []).filter((t) => t !== FAVORITE_TAG);
  return e.favorite ? [...rest, FAVORITE_TAG] : rest;
}

// ── Sections of the connection form ─────────────────────────────────────

const sectionInput =
  'w-full px-3 py-2 bg-surface-3 border border-border hover:border-border-hover rounded-lg text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500';
const sectionLabel = 'block text-[11px] font-semibold text-text-secondary mb-1';

/** Group, favourite, colour label, production guard and notes. */
export function OrganiseFields({ value, onChange, compact }: { value: ProfileExtras; onChange: (v: ProfileExtras) => void; compact?: boolean }) {
  const profiles = useConnectionStore((s) => s.profiles);
  const groups = useMemo(
    () => Array.from(new Set(profiles.map((p) => p.folder?.trim()).filter((f): f is string => !!f))).sort(),
    [profiles]
  );
  const set = <K extends keyof ProfileExtras>(k: K, v: ProfileExtras[K]) => onChange({ ...value, [k]: v });
  return (
    <div className="space-y-4">
      {!compact && (
      <div className="grid grid-cols-[1fr_auto] gap-3 items-end">
        <div>
          <label className={sectionLabel} htmlFor="org-group">
            Group
          </label>
          <input id="org-group" list="org-groups" value={value.folder} onChange={(e) => set('folder', e.target.value)} placeholder="None — e.g. Clients/Acme" className={sectionInput} />
          <datalist id="org-groups">
            {groups.map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
        </div>
        <label className="flex items-center gap-2 pb-2 text-xs text-text-secondary cursor-pointer select-none">
          <input type="checkbox" checked={value.favorite} onChange={(e) => set('favorite', e.target.checked)} className="accent-[#00b857]" />
          <Star size={12} className="text-amber-400" /> Favourite
        </label>
      </div>
      )}
      <div>
        <span className={sectionLabel}>Colour label</span>
        <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Colour label">
          <button
            type="button"
            role="radio"
            aria-checked={!value.color}
            onClick={() => set('color', '')}
            className={`h-6 px-2.5 rounded-full border text-[11px] cursor-pointer bg-transparent ${!value.color ? 'border-brand-500 text-text-primary' : 'border-border text-text-muted'}`}
          >
            None
          </button>
          {LABEL_COLORS.map((c) => (
            <button
              key={c.id}
              type="button"
              role="radio"
              aria-checked={value.color === c.id}
              aria-label={c.label}
              title={c.label}
              onClick={() => set('color', c.id)}
              className={`w-6 h-6 rounded-full cursor-pointer border-2 ${value.color === c.id ? 'border-text-primary scale-110' : 'border-transparent'}`}
              style={{ background: c.hex }}
            />
          ))}
        </div>
      </div>
      <label className="flex items-start gap-2.5 p-3 rounded-lg border border-border bg-surface-2 text-xs text-text-secondary cursor-pointer select-none">
        <input type="checkbox" checked={value.production} onChange={(e) => set('production', e.target.checked)} className="accent-[#ef4444] mt-0.5" />
        <span>
          <span className="flex items-center gap-1 font-semibold text-text-primary">
            <ShieldAlert size={12} className="text-accent-red" /> Production server
          </span>
          FilePilot asks before files here are deleted, overwritten, renamed or moved, and shows a red bar while it is open.
        </span>
      </label>
      <div>
        <label className={sectionLabel} htmlFor="org-notes">
          Notes
        </label>
        <textarea
          id="org-notes"
          value={value.notes}
          onChange={(e) => set('notes', e.target.value)}
          placeholder="Hosting company, support contact, which folder is live…"
          className={sectionInput + ' h-24 resize-y'}
        />
        <p className="mt-1 text-[11px] text-text-muted">Shown when you hover or expand the connection in the sidebar. Do not put passwords here.</p>
      </div>
    </div>
  );
}

/** Start folders and the website address. */
export function FolderFields({ value, onChange, chmod = false }: { value: ProfileExtras; onChange: (v: ProfileExtras) => void; chmod?: boolean }) {
  const set = <K extends keyof ProfileExtras>(k: K, v: ProfileExtras[K]) => onChange({ ...value, [k]: v });
  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <h4 className="text-xs font-semibold text-text-primary">When the connection opens</h4>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={sectionLabel} htmlFor="fold-remote">
              Server folder
            </label>
            <input id="fold-remote" value={value.startRemote} onChange={(e) => set('startRemote', e.target.value)} placeholder="Home folder" className={sectionInput} />
          </div>
          <div>
            <label className={sectionLabel} htmlFor="fold-local">
              Local folder
            </label>
            <input id="fold-local" value={value.startLocal} onChange={(e) => set('startLocal', e.target.value)} placeholder="Unchanged" className={sectionInput} />
          </div>
        </div>
        <label className="flex items-center gap-2 text-xs text-text-secondary cursor-pointer select-none">
          <input type="checkbox" checked={value.openLast} onChange={(e) => set('openLast', e.target.checked)} className="accent-[#00b857]" />
          Open the server folder I used last time instead
        </label>
      </div>
      <div className="space-y-3">
        <h4 className="text-xs font-semibold text-text-primary">Website</h4>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={sectionLabel} htmlFor="fold-web">
              Website address
            </label>
            <input id="fold-web" value={value.webUrl} onChange={(e) => set('webUrl', e.target.value)} placeholder="https://example.com" className={sectionInput} />
          </div>
          <div>
            <label className={sectionLabel} htmlFor="fold-webroot">
              …is this server folder
            </label>
            <input id="fold-webroot" value={value.webRoot} onChange={(e) => set('webRoot', e.target.value)} placeholder="/public_html" className={sectionInput} />
          </div>
        </div>
        {value.webUrl && !/^https?:\/\//i.test(value.webUrl.trim()) ? (
          <p className="text-[11px] text-accent-amber">The website address must start with http:// or https://.</p>
        ) : (
          <p className="text-[11px] text-text-muted">
            Then right-click any file under that folder → <b>Copy Web URL</b> or <b>Open in Browser</b>.
          </p>
        )}
      </div>
      {chmod && (
        <div className="space-y-3">
          <h4 className="text-xs font-semibold text-text-primary">Permissions for new files and folders</h4>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={sectionLabel} htmlFor="mode-files">
                Files
              </label>
              <input
                id="mode-files"
                value={value.uploadFileMode}
                inputMode="numeric"
                maxLength={4}
                onChange={(e) => set('uploadFileMode', e.target.value.replace(/[^0-7]/g, ''))}
                placeholder="The server's own, e.g. 644"
                className={sectionInput}
              />
            </div>
            <div>
              <label className={sectionLabel} htmlFor="mode-dirs">
                Folders
              </label>
              <input
                id="mode-dirs"
                value={value.uploadDirMode}
                inputMode="numeric"
                maxLength={4}
                onChange={(e) => set('uploadDirMode', e.target.value.replace(/[^0-7]/g, ''))}
                placeholder="The server's own, e.g. 755"
                className={sectionInput}
              />
            </div>
          </div>
          <p className="text-[11px] text-text-muted">
            Given to what you upload or make here. Files you replace keep the permissions they had. Leave empty to let the server decide.
          </p>
        </div>
      )}
    </div>
  );
}
