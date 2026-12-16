import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { KeyRound, X, Loader2, CheckCircle2, AlertTriangle, Copy } from 'lucide-react';
import type { ConnectionProfile } from '../../types/connection';
import { invoke } from '@tauri-apps/api/core';
import * as api from '../../lib/tauri-api';
import { useConnectionStore } from '../../stores/connectionStore';
import { useToastStore } from '../../stores/toastStore';
import { ConnectCancelled } from '../../lib/profilePassword';
import { withOption } from '../../lib/connectionMeta';

interface KeySetupState {
  profile: ConnectionProfile | null;
  open: (p: ConnectionProfile) => void;
  close: () => void;
}

/** useKeySetupStore.getState().open(profile) shows the dialog. */
export const useKeySetupStore = create<KeySetupState>((set) => ({
  profile: null,
  open: (profile) => set({ profile }),
  close: () => set({ profile: null }),
}));

type Step = { label: string; state: 'todo' | 'busy' | 'done' | 'failed'; detail?: string };

const STEPS = ['Prepare the key', 'Sign in with your password', 'Add the key to the server', 'Sign in with the key only', 'Use the key for this connection'];

export function SshKeySetupDialog() {
  const { profile, close } = useKeySetupStore();
  const [keys, setKeys] = useState<api.SshKeyInfo[]>([]);
  const [choice, setChoice] = useState<string>('new');
  const [forgetPassword, setForgetPassword] = useState(false);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [publicKey, setPublicKey] = useState('');

  useEffect(() => {
    if (!profile) return;
    setChoice('new');
    setSteps(null);
    setPublicKey('');
    setForgetPassword(false);
    api.listSshKeys().then(setKeys).catch(() => setKeys([]));
  }, [profile]);

  if (!profile) return null;
  const running = !!steps && steps.some((s) => s.state === 'busy');
  const finished = !!steps && !running;
  const ok = finished && steps!.every((s) => s.state === 'done');

  const mark = (i: number, state: Step['state'], detail?: string) =>
    setSteps((prev) => prev!.map((s, j) => (j === i ? { ...s, state, detail } : s)));

  const run = async () => {
    setSteps(STEPS.map((label) => ({ label, state: 'todo' })));
    const cs = useConnectionStore.getState();
    let connectionId: string | null = null;
    let opened = false;
    let step = 0;
    try {
      mark(0, 'busy');
      const key =
        choice === 'new'
          ? await api.createSshKey(`filepilot_${profile.name}`, `${profile.username || 'user'}@filepilot`)
          : keys.find((k) => k.path === choice)!;
      setPublicKey(key.public_key);
      mark(0, 'done', key.path);

      step = 1;
      mark(1, 'busy');
      ({ connectionId, opened } = await cs.connectInBackground(profile));
      mark(1, 'done');

      step = 2;
      mark(2, 'busy');
      const added = await api.installSshKey(connectionId, key.public_key);
      mark(2, 'done', added ? 'Added to ~/.ssh/authorized_keys' : 'It was already there');

      step = 3;
      mark(3, 'busy');
      const updated = withOption(withOption(profile, 'private_key_path', key.path), 'private_key', undefined);
      await api.testConnection({
        protocol: updated.protocol,
        host: updated.host,
        port: updated.port,
        username: updated.username,
        password: undefined,
        options: updated.options,
      });
      mark(3, 'done');

      step = 4;
      mark(4, 'busy');
      await api.updateProfile(updated);
      if (forgetPassword && profile.credential_id) {
        await invoke('forget_profile_password', { id: profile.id }).catch(() => {});
      }
      await cs.loadProfiles();
      mark(4, 'done');
      useToastStore.getState().addToast(`${profile.name} now signs in with an SSH key.`, 'success');
    } catch (e) {
      const msg = e instanceof ConnectCancelled ? 'Cancelled' : String(e).replace(/^Error:\s*/, '');
      mark(step, 'failed', msg);
    } finally {
      if (connectionId && opened) await cs.disconnect(connectionId).catch(() => {});
    }
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="keysetup-title" className="fixed inset-0 z-[100] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm animate-fade-in" onClick={() => !running && close()} />
      <div className="relative w-full max-w-md bg-surface-1 border border-border rounded-xl shadow-2xl animate-scale-in text-left">
        <div className="flex items-center gap-3 px-5 py-4 border-b border-border">
          <div className="p-2 rounded-lg bg-brand-500/10 text-brand-500">
            <KeyRound size={18} />
          </div>
          <div className="flex-1 min-w-0">
            <h3 id="keysetup-title" className="text-sm font-bold text-text-primary">
              Sign in to {profile.name} with an SSH key
            </h3>
            <p className="text-[11px] text-text-muted truncate">
              {profile.username ? `${profile.username}@` : ''}
              {profile.host}
            </p>
          </div>
          <button onClick={close} disabled={running} aria-label="Close" className="p-1 rounded text-text-muted hover:text-text-primary bg-transparent border-none cursor-pointer disabled:opacity-40">
            <X size={16} />
          </button>
        </div>

        <div className="px-5 py-4 space-y-3 text-xs">
          {!steps ? (
            <>
              <p className="text-text-secondary leading-relaxed">
                A key is safer than a password and you never type it again. FilePilot signs in once with your password, adds
                the key's public half to the server, checks that the key works, and only then switches this connection to it.
              </p>
              <div className="space-y-1.5">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="radio" name="key" checked={choice === 'new'} onChange={() => setChoice('new')} className="accent-[#00b857]" />
                  <span className="text-text-primary font-medium">Create a new key</span>
                  <span className="text-text-muted">(Ed25519, saved in ~/.ssh)</span>
                </label>
                {keys.map((k) => (
                  <label key={k.path} className="flex items-center gap-2 cursor-pointer min-w-0">
                    <input type="radio" name="key" checked={choice === k.path} onChange={() => setChoice(k.path)} className="accent-[#00b857]" />
                    <span className="text-text-primary truncate" title={k.path}>
                      Use {k.path.split(/[\\/]/).pop()}
                    </span>
                    <span className="text-text-muted truncate">{k.public_key.split(' ')[0]}</span>
                  </label>
                ))}
              </div>
              {profile.credential_id && (
                <label className="flex items-center gap-2 cursor-pointer text-text-secondary">
                  <input type="checkbox" checked={forgetPassword} onChange={(e) => setForgetPassword(e.target.checked)} className="accent-[#00b857]" />
                  Forget the saved password once the key works
                </label>
              )}
            </>
          ) : (
            <ol className="space-y-2">
              {steps.map((s) => (
                <li key={s.label} className="flex items-start gap-2">
                  <span className="mt-0.5 shrink-0">
                    {s.state === 'busy' ? (
                      <Loader2 size={13} className="animate-spin text-brand-500" />
                    ) : s.state === 'done' ? (
                      <CheckCircle2 size={13} className="text-accent-green" />
                    ) : s.state === 'failed' ? (
                      <AlertTriangle size={13} className="text-accent-red" />
                    ) : (
                      <span className="block w-3 h-3 rounded-full border border-border" />
                    )}
                  </span>
                  <span className="min-w-0">
                    <span className={s.state === 'todo' ? 'text-text-muted' : 'text-text-primary'}>{s.label}</span>
                    {s.detail && <span className={`block text-[11px] break-words ${s.state === 'failed' ? 'text-accent-red' : 'text-text-muted'}`}>{s.detail}</span>}
                  </span>
                </li>
              ))}
            </ol>
          )}
          {finished && !ok && (
            <p className="text-[11px] text-text-secondary">The connection still uses your password; nothing about it was changed.</p>
          )}
          {publicKey && (
            <button
              type="button"
              onClick={() => navigator.clipboard.writeText(publicKey).then(() => useToastStore.getState().addToast('Public key copied.', 'success', 2000))}
              className="inline-flex items-center gap-1 text-[11px] text-brand-500 hover:underline bg-transparent border-none cursor-pointer p-0"
            >
              <Copy size={11} /> Copy the public key
            </button>
          )}
        </div>

        <div className="flex justify-end gap-2 px-5 py-3 border-t border-border">
          {!steps || (finished && !ok) ? (
            <>
              <button onClick={close} className="px-3 py-1.5 rounded-lg border border-border text-[11px] font-semibold text-text-secondary bg-transparent cursor-pointer">
                Cancel
              </button>
              <button onClick={run} className="px-3 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-500 text-[11px] font-semibold text-white border-none cursor-pointer">
                {steps ? 'Try again' : 'Set up key login'}
              </button>
            </>
          ) : (
            <button onClick={close} disabled={running} className="px-3 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-500 text-[11px] font-semibold text-white border-none cursor-pointer disabled:opacity-50">
              Done
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
