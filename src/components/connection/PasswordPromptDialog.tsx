import { useEffect, useRef, useState } from 'react';
import { KeyRound, Eye, EyeOff, X, Check, AlertTriangle } from 'lucide-react';
import { usePasswordPromptStore } from '../../stores/passwordPromptStore';

/** Asks for the password of a saved connection that has none, or whose
 *  password the server rejected. */
export function PasswordPromptDialog() {
  const request = usePasswordPromptStore((s) => s.request);
  const close = usePasswordPromptStore((s) => s.close);
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [show, setShow] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!request) return;
    setPassword('');
    setShow(false);
    const t = setTimeout(() => inputRef.current?.focus(), 50);
    return () => clearTimeout(t);
  }, [request]);

  if (!request) return null;

  const submit = () => {
    if (!password) return;
    close({ password, remember });
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="pw-prompt-title" className="fixed inset-0 z-[110] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm animate-fade-in" onClick={() => close(null)} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            close(null);
          }
        }}
        className="relative w-full max-w-sm bg-surface-1 border border-border rounded-xl shadow-2xl p-5 text-left space-y-4 animate-scale-in"
      >
        <div className="flex items-center gap-3">
          <div className={`p-2 rounded-lg shrink-0 ${request.rejected ? 'bg-accent-amber/10 text-accent-amber' : 'bg-brand-500/10 text-brand-500'}`}>
            {request.rejected ? <AlertTriangle size={20} /> : <KeyRound size={20} />}
          </div>
          <h3 id="pw-prompt-title" className="text-sm font-bold text-text-primary">
            {request.title}
          </h3>
        </div>
        <p className="text-xs text-text-secondary leading-relaxed">{request.message}</p>
        <div className="space-y-1.5">
          <label htmlFor="pw-prompt-input" className="block text-[11px] text-text-muted truncate">
            Password for <span className="text-text-primary font-medium">{request.account}</span>
          </label>
          <div className="relative">
            <input
              id="pw-prompt-input"
              ref={inputRef}
              type={show ? 'text' : 'password'}
              autoComplete="off"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full h-9 pl-3 pr-9 rounded-lg border border-border bg-surface-0 text-sm text-text-primary focus:outline-none focus:border-brand-500"
            />
            <button
              type="button"
              onClick={() => setShow((v) => !v)}
              aria-label={show ? 'Hide password' : 'Show password'}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-text-muted hover:text-text-primary bg-transparent border-none cursor-pointer"
            >
              {show ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>
          <label className="flex items-center gap-2 text-xs text-text-secondary cursor-pointer select-none">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="accent-[#00b857]" />
            Remember password (saved in the system keychain)
          </label>
        </div>
        <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
          <button
            type="button"
            onClick={() => close(null)}
            className="px-3 py-1.5 rounded-lg border border-border text-[11px] font-semibold text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer flex items-center gap-1 bg-transparent"
          >
            <X size={12} /> Cancel
          </button>
          <button
            type="submit"
            disabled={!password}
            className="px-3 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-500 text-[11px] font-semibold text-white cursor-pointer flex items-center gap-1 border-none disabled:opacity-50"
          >
            <Check size={12} /> Connect
          </button>
        </div>
      </form>
    </div>
  );
}
