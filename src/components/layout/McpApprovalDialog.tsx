import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Bot, KeyRound, ShieldAlert, ShieldQuestion, Workflow } from 'lucide-react';
import { notifyDesktop } from '../../lib/notifications';
import { useWorkflowStore } from '../../stores/workflowStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { workflowConnections } from '../../lib/workflows/catalog';
import { makeNames } from '../../lib/workflows/engine';
import { isProduction } from '../../lib/connectionMeta';

/** A question from an AI agent's FilePilot process (src-tauri/src/mcp_broker.rs). */
interface Question {
  id: string;
  kind: 'change' | 'secrets' | 'workflow';
  client: string;
  /** The connection, or the workflow's name. */
  connection: string;
  tool?: string | null;
  target?: string | null;
  workflow?: {
    id: string;
    description?: string | null;
    testRun: boolean;
    inputs: Record<string, string>;
    /** It may change production servers: asked every time. */
    production: boolean;
  };
}

const ACTIONS: Record<string, string> = {
  upload: 'upload',
  write_text_file: 'write',
  create_folder: 'create the folder',
  rename: 'rename',
  delete: 'delete',
};

/**
 * Asks the user to allow what an AI agent wants to do: a change on an
 * "ask me" connection, or opening connections whose passwords are protected
 * by the master password. Questions wait in line; unanswered ones are
 * refused after five minutes.
 */
export function McpApprovalDialog() {
  const [queue, setQueue] = useState<Question[]>([]);
  const workflows = useWorkflowStore((s) => s.workflows);
  const profiles = useConnectionStore((s) => s.profiles);

  useEffect(() => {
    const offs: Array<() => void> = [];
    let gone = false;
    listen<Question>('mcp-approval', (e) => {
      const q = e.payload;
      setQueue((list) => (list.some((x) => x.id === q.id) ? list : [...list, q]));
      const what =
        q.kind === 'secrets'
          ? `wants to open password-protected connections, starting with ${q.connection}`
          : q.kind === 'workflow'
            ? `wants to ${q.workflow?.testRun ? 'test-run' : 'run'} the workflow “${q.connection}”`
            : `wants to ${ACTIONS[q.tool ?? ''] ?? q.tool} ${q.target ?? ''} on ${q.connection}`;
      notifyDesktop('agents', `${q.client} is waiting for you`, `${what}. Answer in FilePilot.`);
    }).then((off) => (gone ? off() : offs.push(off)));
    listen<string>('mcp-approval-closed', (e) => {
      setQueue((list) => list.filter((q) => q.id !== e.payload));
    }).then((off) => (gone ? off() : offs.push(off)));
    return () => {
      gone = true;
      offs.forEach((off) => off());
    };
  }, []);

  const current = queue[0];

  const answer = async (a: 'once' | 'session' | 'deny') => {
    if (!current) return;
    setQueue((list) => list.filter((q) => q.id !== current.id));
    await invoke('mcp_answer', { id: current.id, answer: a }).catch(() => {});
  };
  const answerRef = useRef(answer);
  answerRef.current = answer;

  useEffect(() => {
    if (!current) return;
    // Not the Allow button: a stray Enter should not allow anything.
    window.setTimeout(() => document.getElementById('mcp-deny')?.focus(), 0);
    // Escape is ours while a question is open (not the window below's).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      answerRef.current('deny');
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [current?.id]);

  if (!current) return null;

  const isSecrets = current.kind === 'secrets';
  const wf = current.kind === 'workflow' ? current.workflow : undefined;
  const action = ACTIONS[current.tool ?? ''] ?? current.tool;
  const inputs = Object.entries(wf?.inputs ?? {});
  const title = isSecrets
    ? 'Let an AI agent open your connections?'
    : wf
      ? wf.testRun
        ? 'Test-run this workflow?'
        : 'Run this workflow?'
      : `Allow this ${action === 'delete' ? 'deletion' : 'change'}?`;
  // Not for the rest of the session: secrets are, production workflows never.
  const offerSession = !isSecrets && !wf?.production;
  // Where the workflow works: its own connections, whatever agents may do on them.
  const saved = wf ? workflows.find((w) => w.id === wf.id) : undefined;
  const used = saved ? workflowConnections(saved) : undefined;
  const names = makeNames();
  const places = (used ?? [])
    .filter((c) => c !== 'trigger' && c !== 'item')
    .map((c) => ({ id: c, name: names.connection(c), production: !!profiles.find((p) => p.id === c && isProduction(p)) }));

  return (
    <div role="alertdialog" aria-modal="true" aria-labelledby="mcp-q-title" aria-describedby="mcp-q-body" className="fixed inset-0 z-[120] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
      <div
        className="relative w-full max-w-md bg-surface-1 text-text-primary border border-border rounded-xl shadow-2xl overflow-hidden animate-fade-in text-xs"
      >
        <div className="flex items-start gap-3 px-5 pt-5">
          <div className={`p-2 rounded-lg shrink-0 ${isSecrets || wf?.production ? 'bg-amber-500/10 text-amber-500' : 'bg-brand-500/10 text-brand-500'}`}>
            {isSecrets ? <KeyRound size={18} /> : wf ? <Workflow size={18} /> : <ShieldQuestion size={18} />}
          </div>
          <div className="min-w-0">
            <h2 id="mcp-q-title" className="text-sm font-bold">
              {title}
            </h2>
            <p className="flex items-center gap-1 mt-0.5 text-[11px] text-text-muted">
              <Bot size={11} /> {current.client}
            </p>
          </div>
        </div>

        <div id="mcp-q-body" className="px-5 py-4 space-y-3">
          {wf ? (
            <>
              <p className="text-[12px] text-text-secondary">
                It wants to {wf.testRun ? 'test-run' : 'run'} <span className="font-semibold text-text-primary">{current.connection}</span>
                {wf.testRun ? ', which shows what it would do and changes nothing.' : '.'}
              </p>
              {wf.description && <p className="text-[11px] text-text-muted">{wf.description}</p>}
              {used !== undefined && (
                <div className="text-[11px] text-text-secondary">
                  <span className="text-text-muted">Works on: </span>
                  {used === null ? (
                    <span>any connection (it runs code)</span>
                  ) : places.length === 0 ? (
                    <span>no connections</span>
                  ) : (
                    places.map((p, i) => (
                      <span key={p.id}>
                        {i > 0 && ', '}
                        <span className="font-semibold text-text-primary">{p.name}</span>
                        {p.production && <span className="ml-1 px-1 rounded text-[10px] font-bold text-accent-red bg-accent-red/10">PROD</span>}
                      </span>
                    ))
                  )}
                  <span className="block text-text-muted mt-0.5">The run uses these as the workflow is set up, whatever agents may do on them.</span>
                </div>
              )}
              {inputs.length > 0 && (
                <dl className="text-[11px] bg-surface-0 border border-border rounded-md px-3 py-2 space-y-1 max-h-32 overflow-y-auto">
                  {inputs.map(([k, v]) => (
                    <div key={k} className="flex gap-2 min-w-0">
                      <dt className="text-text-muted shrink-0">{k}</dt>
                      <dd className="font-mono text-text-primary break-all">{v || '(empty)'}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {wf.production && !wf.testRun && (
                <p className="flex items-start gap-1.5 text-[11px] text-amber-500">
                  <ShieldAlert size={12} className="shrink-0 mt-0.5" />
                  This workflow may change servers marked as production, so you are asked every time.
                </p>
              )}
              <p className="text-[11px] text-text-muted">It runs as when you run it, and its run is listed with the workflow.</p>
            </>
          ) : isSecrets ? (
            <p className="text-[12px] text-text-secondary leading-relaxed">
              It wants to open <span className="font-semibold text-text-primary">{current.connection}</span>, whose password is protected by
              your master password. If you allow it, this agent session can open the connections you let agents use, until the agent
              closes. It still can only do what you set under Settings → AI agents.
            </p>
          ) : (
            <>
              <p className="text-[12px] text-text-secondary">
                It wants to <span className="font-semibold text-text-primary">{action}</span> on{' '}
                <span className="font-semibold text-text-primary">{current.connection}</span>:
              </p>
              <div className="font-mono text-[11px] text-text-primary bg-surface-0 border border-border rounded-md px-3 py-2 break-all max-h-32 overflow-y-auto">
                {current.target}
              </div>
              <p className="text-[11px] text-text-muted">FilePilot keeps a copy of what this replaces or deletes, so you can undo it under Settings → AI agents.</p>
            </>
          )}
          {queue.length > 1 && <p className="text-[11px] text-text-muted">{queue.length - 1} more waiting</p>}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 px-5 py-3 border-t border-border bg-surface-2">
          <button
            id="mcp-deny"
            type="button"
            onClick={() => answer('deny')}
            className="h-8 px-4 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-xs font-semibold text-text-primary cursor-pointer"
          >
            Deny
          </button>
          {offerSession && (
            <button
              type="button"
              onClick={() => answer('session')}
              title={wf ? `Allow runs of ${current.connection} until this agent closes` : `Allow every change on ${current.connection} until this agent closes`}
              className="h-8 px-4 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-xs font-semibold text-text-primary cursor-pointer"
            >
              Allow for this session
            </button>
          )}
          <button
            type="button"
            onClick={() => answer(isSecrets ? 'session' : 'once')}
            className="h-8 px-4 rounded-lg border-none bg-[#00b857] hover:bg-[#009b46] text-white text-xs font-bold cursor-pointer"
          >
            {isSecrets ? 'Allow' : 'Allow once'}
          </button>
        </div>
      </div>
    </div>
  );
}
