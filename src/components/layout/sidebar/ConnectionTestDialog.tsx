import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { CheckCircle2, XCircle, Loader2, KeyRound, WifiOff, X, Pencil, RefreshCw, AlertTriangle } from 'lucide-react';
import type { ConnectionProfile } from '../../../types/connection';
import * as api from '../../../lib/tauri-api';
import { useConnectionStore } from '../../../stores/connectionStore';
import { usePasswordPromptStore } from '../../../stores/passwordPromptStore';
import { testProfile, testProfiles, type TestResult } from '../../../lib/profileActions';

interface TestState {
  title: string | null;
  profiles: ConnectionProfile[];
  open: (title: string, profiles: ConnectionProfile[]) => void;
  close: () => void;
}

/** Open with useConnectionTestStore.getState().open("Group X", profiles). */
export const useConnectionTestStore = create<TestState>((set) => ({
  title: null,
  profiles: [],
  open: (title, profiles) => set({ title, profiles }),
  close: () => set({ title: null, profiles: [] }),
}));

const LABEL: Record<TestResult['status'], string> = {
  pending: 'Testing…',
  ok: 'Connected',
  no_password: 'No password saved',
  bad_password: 'Password rejected',
  unreachable: 'Server not reachable',
  failed: 'Failed',
};

function StatusIcon({ r }: { r?: TestResult }) {
  if (!r || r.status === 'pending') return <Loader2 size={14} className="animate-spin text-text-muted" />;
  if (r.status === 'ok') return <CheckCircle2 size={14} className="text-accent-green" />;
  if (r.status === 'no_password' || r.status === 'bad_password') return <KeyRound size={14} className="text-accent-amber" />;
  if (r.status === 'unreachable') return <WifiOff size={14} className="text-accent-red" />;
  return <XCircle size={14} className="text-accent-red" />;
}

export function ConnectionTestDialog() {
  const { title, profiles, close } = useConnectionTestStore();
  const [results, setResults] = useState<Record<string, TestResult>>({});
  const [running, setRunning] = useState(false);

  const run = async (list: ConnectionProfile[]) => {
    setRunning(true);
    await testProfiles(list, (id, r) => setResults((prev) => ({ ...prev, [id]: r })));
    setRunning(false);
  };

  useEffect(() => {
    if (!title) return;
    setResults({});
    run(profiles);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, profiles]);

  if (!title) return null;

  const fixPassword = async (p: ConnectionProfile) => {
    const answer = await usePasswordPromptStore.getState().ask({
      title: `Password for ${p.name}`,
      message: 'Enter the password; it is checked against the server before it is saved.',
      account: p.username ? `${p.username} @ ${p.host}` : p.host,
      rejected: results[p.id]?.status === 'bad_password',
    });
    if (!answer) return;
    setResults((prev) => ({ ...prev, [p.id]: { status: 'pending' } }));
    const r = await testProfile(p, answer.password);
    if (r.status === 'ok' && answer.remember) {
      await api.updateProfile(p, answer.password).catch(() => {});
      await useConnectionStore.getState().loadProfiles();
    }
    setResults((prev) => ({ ...prev, [p.id]: r }));
  };

  const counts = Object.values(results).reduce<Record<string, number>>((acc, r) => {
    acc[r.status] = (acc[r.status] || 0) + 1;
    return acc;
  }, {});
  const failing = profiles.filter((p) => results[p.id] && results[p.id].status !== 'ok' && results[p.id].status !== 'pending');

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="conn-test-title" className="fixed inset-0 z-[100] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm animate-fade-in" onClick={close} />
      <div className="relative w-full max-w-lg max-h-[80vh] flex flex-col bg-surface-1 border border-border rounded-xl shadow-2xl animate-scale-in text-left">
        <div className="flex items-center justify-between px-5 py-3 border-b border-border">
          <div>
            <h3 id="conn-test-title" className="text-sm font-bold text-text-primary">
              Test connections — {title}
            </h3>
            <p className="text-[11px] text-text-muted">
              {running ? 'Testing…' : `${counts.ok || 0} of ${profiles.length} connected`}
              {failing.length > 0 && !running ? ` · ${failing.length} need attention` : ''}
            </p>
          </div>
          <button onClick={close} aria-label="Close" className="p-1 rounded hover:bg-surface-hover text-text-muted bg-transparent border-none cursor-pointer">
            <X size={16} />
          </button>
        </div>
        <ul className="flex-1 overflow-y-auto divide-y divide-border">
          {profiles.map((p) => {
            const r = results[p.id];
            return (
              <li key={p.id} className="flex items-start gap-2.5 px-5 py-2.5 text-xs">
                <span className="mt-0.5">
                  <StatusIcon r={r} />
                </span>
                <div className="flex-1 min-w-0">
                  <div className="font-medium text-text-primary truncate">{p.name}</div>
                  <div className="text-[11px] text-text-muted truncate">
                    {r ? LABEL[r.status] : 'Waiting…'}
                    {r?.message && r.status !== 'bad_password' ? ` — ${r.message}` : ''}
                  </div>
                </div>
                {(r?.status === 'no_password' || r?.status === 'bad_password') && (
                  <button
                    onClick={() => fixPassword(p)}
                    className="shrink-0 inline-flex items-center gap-1 h-6 px-2 rounded-md bg-brand-600 hover:bg-brand-500 text-white text-[11px] font-semibold border-none cursor-pointer"
                  >
                    <KeyRound size={11} /> Enter password
                  </button>
                )}
                {(r?.status === 'unreachable' || r?.status === 'failed') && (
                  <button
                    onClick={() => {
                      close();
                      window.dispatchEvent(new CustomEvent('edit-connection-profile', { detail: p.id }));
                    }}
                    className="shrink-0 inline-flex items-center gap-1 h-6 px-2 rounded-md border border-border text-text-secondary hover:text-text-primary text-[11px] bg-transparent cursor-pointer"
                  >
                    <Pencil size={11} /> Edit
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        <div className="flex items-center justify-between gap-2 px-5 py-3 border-t border-border">
          <span className="text-[11px] text-text-muted flex items-center gap-1">
            {(counts.unreachable || 0) + (counts.failed || 0) > 0 && (
              <>
                <AlertTriangle size={11} /> Unreachable servers may be offline or need a VPN.
              </>
            )}
          </span>
          <div className="flex gap-2">
            <button
              disabled={running || failing.length === 0}
              onClick={() => run(failing)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-border text-[11px] font-semibold text-text-secondary hover:text-text-primary bg-transparent cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={12} /> Retry failed
            </button>
            <button
              onClick={close}
              className="px-3 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-500 text-[11px] font-semibold text-white border-none cursor-pointer"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
