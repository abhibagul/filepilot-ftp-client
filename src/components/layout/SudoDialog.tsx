/**
 * "Become superuser to …?": shown when an SSH server refused an upload,
 * rename, new folder, delete, save or permission change for lack of
 * permission. See lib/sudoUpload.
 */
import { useEffect, useRef, useState } from 'react';
import { ShieldCheck, KeyRound, Loader2, X, FileText } from 'lucide-react';
import { serverName, useSudoStore } from '../../lib/sudoUpload';

const btn = 'h-8 px-3 rounded-lg text-[11px] font-semibold cursor-pointer transition-all inline-flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-default';

export function SudoDialog() {
  const { queue, ask, busy, error, run, dismiss } = useSudoStore();
  const [password, setPassword] = useState('');
  const [always, setAlways] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const current = queue[0];
  const server = current?.connectionId;
  const needsPassword = ask !== 'confirm';

  useEffect(() => {
    if (ask === 'wrong-password') setPassword('');
    if (needsPassword) passwordRef.current?.focus();
  }, [ask, needsPassword]);
  useEffect(() => {
    if (!server) {
      setPassword('');
      setAlways(false);
    }
  }, [server]);

  if (!current || !server) return null;

  const name = serverName(server);
  const paths = current.paths;
  const folder = (paths[0] ?? '/').replace(/\/[^/]*$/, '') || '/';
  const go = () => {
    if (busy || (needsPassword && !password)) return;
    void run({ password: needsPassword ? password : undefined, always });
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="sudo-title" className="fixed inset-0 z-[100] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm animate-fade-in" onClick={() => !busy && dismiss()} />
      <form
        className="relative w-full max-w-md bg-surface-1 border border-border rounded-xl shadow-2xl text-left animate-scale-in overflow-hidden"
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !busy) {
            e.stopPropagation();
            dismiss();
          }
        }}
      >
        <div className="p-5 space-y-4">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-lg shrink-0 bg-amber-500/10 text-amber-600 dark:text-amber-400">
              <ShieldCheck size={20} />
            </div>
            <div className="min-w-0">
              <h3 id="sudo-title" className="m-0 text-sm font-bold text-text-primary">
                Become superuser to {current.verb}?
              </h3>
              <p className="m-0 mt-1 text-xs text-text-secondary leading-relaxed">
                Your login on <span className="font-semibold text-text-primary">{name}</span> may not change{' '}
                <span className="font-mono text-[11px] text-text-primary break-all">{folder}</span>. FilePilot can do it with <span className="font-mono text-[11px]">sudo</span>; files it
                replaces keep their owner and permissions.
                {queue.length > 1 && <span className="text-text-muted"> ({queue.length - 1} more after this.)</span>}
              </p>
            </div>
          </div>

          <ul className="m-0 p-0 list-none max-h-28 overflow-y-auto rounded-lg border border-border bg-surface-2/60 divide-y divide-border">
            {paths.slice(0, 20).map((p) => (
              <li key={p} className="flex items-center gap-2 px-3 h-7 text-[11.5px] text-text-primary">
                <FileText size={12} className="text-text-muted shrink-0" />
                <span className="truncate font-mono text-[11px]">{p}</span>
              </li>
            ))}
            {paths.length > 20 && <li className="px-3 h-7 flex items-center text-[11px] text-text-muted">and {paths.length - 20} more</li>}
          </ul>

          {needsPassword ? (
            <div className="space-y-1.5">
              <label htmlFor="sudo-password" className="flex items-center gap-1.5 text-[11px] font-semibold text-text-secondary">
                <KeyRound size={12} /> {ask === 'wrong-password' ? 'That password did not work. Your password for sudo:' : 'No saved password for sudo. Your password:'}
              </label>
              <input
                id="sudo-password"
                ref={passwordRef}
                type="password"
                autoComplete="off"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={`w-full bg-surface-2 border rounded-lg px-3 py-2 text-xs text-text-primary focus:outline-none transition-all ${
                  ask === 'wrong-password' ? 'border-accent-red/60 focus:border-accent-red' : 'border-border focus:border-brand-500'
                }`}
              />
              <p className="m-0 text-[10.5px] text-text-muted">Used for this only; not saved.</p>
            </div>
          ) : (
            <p className="m-0 text-[11px] text-text-muted">Uses this connection's saved password; it is sent to sudo over the encrypted connection, never written in a command or the logs.</p>
          )}

          {error && <p className="m-0 px-3 py-2 rounded-lg bg-accent-red/10 text-accent-red text-[11.5px] break-words">{error}</p>}

          <label className="flex items-center gap-2 text-[11.5px] text-text-secondary cursor-pointer select-none">
            <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} className="accent-[var(--color-brand-500)]" />
            Don't ask again for {name} until I close FilePilot
          </label>
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-border bg-surface-2/50">
          <button type="button" onClick={dismiss} disabled={busy} className={`${btn} border border-border text-text-secondary hover:text-text-primary hover:bg-surface-hover bg-transparent`}>
            <X size={12} /> Not now
          </button>
          <button type="submit" disabled={busy || (needsPassword && !password)} className={`${btn} border-none bg-brand-600 hover:bg-brand-500 text-white shadow-lg shadow-brand-600/15`}>
            {busy ? <Loader2 size={12} className="animate-spin" /> : <ShieldCheck size={12} />}
            {busy ? 'Finishing…' : 'Use sudo'}
          </button>
        </div>
      </form>
    </div>
  );
}
