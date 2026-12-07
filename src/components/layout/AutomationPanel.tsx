import { useEffect, useMemo, useState } from 'react';
import { Plus, Play, Pencil, Trash2, Zap, CheckCircle2, XCircle, X, Code2, Bell, Webhook, Square, Info } from 'lucide-react';
import {
  EVENT_FIELDS,
  EVENT_LABELS,
  useAutomationStore,
  type AutomationAction,
  type AutomationEventType,
  type AutomationRule,
} from '../../stores/automationStore';
import { useMacroStore } from '../../stores/macroStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { useModalStore } from '../../stores/modalStore';
import { useToastStore } from '../../stores/toastStore';
import { listSyncJobs, type SyncJob } from '../../lib/tauri-api';
import { runningScriptCount, stopAllScripts } from '../../lib/macroSandbox';
import { formatAgo } from '../../lib/schedule';

const inputCls =
  'h-8 px-2.5 bg-surface-1 border border-border rounded-md text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500';
const btnCls =
  'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md border border-border bg-surface-1 hover:bg-surface-hover text-xs text-text-primary cursor-pointer disabled:opacity-50';
const iconBtn = 'p-1.5 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer';

const isTransferEvent = (e: AutomationEventType) => e === 'upload_completed' || e === 'download_completed' || e === 'transfer_failed';
const isConnectionEvent = (e: AutomationEventType) => e === 'connected' || e === 'disconnected' || isTransferEvent(e);

const DEFAULT_MESSAGES: Record<AutomationEventType, string> = {
  app_started: 'FilePilot started',
  connected: 'Connected to {server}',
  disconnected: 'Disconnected from {server}',
  upload_completed: 'Uploaded {file} to {server}',
  download_completed: 'Downloaded {file} from {server}',
  transfer_failed: 'Transfer of {file} failed: {error}',
  job_finished: 'Job {job}: {message}',
};

/** Close the Settings dialog (opening a script tab needs the main view). */
type Props = { onCloseSettings: () => void };

export function AutomationPanel({ onCloseSettings }: Props) {
  const rules = useAutomationStore((s) => s.rules);
  const runs = useAutomationStore((s) => s.runs);
  const setEnabled = useAutomationStore((s) => s.setEnabled);
  const deleteRule = useAutomationStore((s) => s.deleteRule);
  const testRule = useAutomationStore((s) => s.testRule);
  const clearRuns = useAutomationStore((s) => s.clearRuns);
  const scripts = useMacroStore((s) => s.scripts);
  const profiles = useConnectionStore((s) => s.profiles);
  const confirm = useModalStore((s) => s.confirm);
  const toast = useToastStore((s) => s.addToast);
  const [editing, setEditing] = useState<AutomationRule | 'new' | null>(null);
  const [jobs, setJobs] = useState<SyncJob[]>([]);
  const [scriptsRunning, setScriptsRunning] = useState(runningScriptCount());

  useEffect(() => {
    listSyncJobs().then(setJobs).catch(() => setJobs([]));
    const t = setInterval(() => setScriptsRunning(runningScriptCount()), 1000);
    return () => clearInterval(t);
  }, []);

  const describeRule = (r: AutomationRule) => {
    const when = [EVENT_LABELS[r.event]];
    if (r.profileId) when.push(`on ${profiles.find((p) => p.id === r.profileId)?.name ?? 'a deleted connection'}`);
    if (r.filePattern?.trim()) when.push(`(${r.filePattern.trim()})`);
    if (r.event === 'job_finished') {
      if (r.jobId) when.push(`“${jobs.find((j) => j.id === r.jobId)?.name ?? 'a deleted job'}”`);
      if (r.jobStatus === 'success') when.push('successfully');
      if (r.jobStatus === 'problem') when.push('with problems');
    }
    const a = r.action;
    const then =
      a.type === 'run_script'
        ? `run “${scripts.find((s) => s.id === a.scriptId)?.name ?? 'a deleted script'}”`
        : a.type === 'notify'
          ? 'show a notification'
          : 'send a webhook';
    return { when: when.join(' '), then };
  };

  const lastRun = (ruleId: string) => runs.find((r) => r.ruleId === ruleId);

  return (
    <div className="space-y-5 text-left">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-semibold text-text-primary">
            <Zap size={15} className="text-brand-400" /> Automations
          </div>
          <p className="text-xs text-text-secondary leading-relaxed max-w-xl">
            Do something when something happens: show a notification when an upload fails, post to Slack when the nightly
            backup finishes, or run a script that moves each uploaded CSV into an archive folder.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setEditing('new')}
          className="inline-flex items-center gap-1 h-8 px-3 rounded-md bg-brand-500 hover:bg-brand-400 text-white text-xs font-semibold border-none cursor-pointer shrink-0"
        >
          <Plus size={13} /> New automation
        </button>
      </div>

      {rules.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-6 text-center space-y-2">
          <p className="text-xs text-text-primary font-medium">No automations yet</p>
          <p className="text-[11px] text-text-muted">Start with an example:</p>
          <div className="flex flex-wrap justify-center gap-2">
            <button
              type="button"
              className={btnCls}
              onClick={() =>
                useAutomationStore.getState().saveRule({
                  id: crypto.randomUUID(),
                  name: 'Tell me when a transfer fails',
                  enabled: true,
                  event: 'transfer_failed',
                  action: { type: 'notify', message: DEFAULT_MESSAGES.transfer_failed },
                })
              }
            >
              <Bell size={12} /> Notify on failed transfers
            </button>
            <button
              type="button"
              className={btnCls}
              onClick={() =>
                setEditing({
                  id: crypto.randomUUID(),
                  name: 'Post scheduled job results',
                  enabled: true,
                  event: 'job_finished',
                  jobStatus: 'any',
                  action: { type: 'webhook', url: '', message: DEFAULT_MESSAGES.job_finished },
                })
              }
            >
              <Webhook size={12} /> Post job results to a webhook
            </button>
          </div>
        </div>
      ) : (
        <div className="rounded-lg border border-border divide-y divide-border overflow-hidden">
          {rules.map((r) => {
            const d = describeRule(r);
            const last = lastRun(r.id);
            return (
              <div key={r.id} className={`flex items-center gap-3 px-3 py-2.5 ${r.enabled ? '' : 'opacity-60'}`}>
                <button
                  type="button"
                  role="switch"
                  aria-checked={r.enabled}
                  aria-label={`${r.enabled ? 'Turn off' : 'Turn on'} ${r.name}`}
                  onClick={() => setEnabled(r.id, !r.enabled)}
                  className={`relative inline-flex h-4 w-7 shrink-0 rounded-full border-none cursor-pointer transition-colors ${
                    r.enabled ? 'bg-brand-500' : 'bg-border-hover'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-transform ${r.enabled ? 'translate-x-3.5' : 'translate-x-0.5'}`}
                  />
                </button>
                <div className="flex-1 min-w-0">
                  <div className="text-xs font-semibold text-text-primary truncate">{r.name}</div>
                  <div className="text-[11px] text-text-secondary truncate">
                    When <b className="font-medium text-text-primary">{d.when.toLowerCase()}</b> → {d.then}
                  </div>
                  {last && (
                    <div className={`text-[11px] truncate ${last.ok ? 'text-text-muted' : 'text-accent-red'}`} title={last.message}>
                      {last.ok ? '✓' : '✗'} {formatAgo(last.at)} · {last.message}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  className={iconBtn}
                  title="Run now with example data"
                  aria-label={`Test ${r.name}`}
                  onClick={() =>
                    testRule(r).then(
                      () => toast(`“${r.name}” ran.`, 'success', 2500),
                      (e) => toast(`“${r.name}” failed: ${e instanceof Error ? e.message : e}`, 'error')
                    )
                  }
                >
                  <Play size={13} />
                </button>
                <button type="button" className={iconBtn} title="Edit" aria-label={`Edit ${r.name}`} onClick={() => setEditing(r)}>
                  <Pencil size={13} />
                </button>
                <button
                  type="button"
                  className={`${iconBtn} hover:text-accent-red`}
                  title="Delete"
                  aria-label={`Delete ${r.name}`}
                  onClick={async () => {
                    if (await confirm('Delete automation', `Delete “${r.name}”? Its script is kept.`)) deleteRule(r.id);
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex items-start gap-2 rounded-md bg-surface-2 border border-border px-3 py-2 text-[11px] text-text-secondary">
        <Info size={13} className="shrink-0 mt-0.5 text-text-muted" />
        <span>
          Automations run while FilePilot is open. Scripts run isolated from the app: they can only use the <code>fp</code> calls
          (files, transfers, notifications) and the network. Only run scripts you trust.
          {scriptsRunning > 0 && (
            <button
              type="button"
              onClick={() => toast(`Stopped ${stopAllScripts()} script(s).`, 'info', 2500)}
              className="ml-2 inline-flex items-center gap-1 text-accent-red hover:underline bg-transparent border-none cursor-pointer p-0 text-[11px]"
            >
              <Square size={10} /> Stop {scriptsRunning} running script(s)
            </button>
          )}
        </span>
      </div>

      {runs.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">Recent runs</span>
            <button type="button" onClick={clearRuns} className="text-[11px] text-text-muted hover:text-text-primary bg-transparent border-none cursor-pointer">
              Clear
            </button>
          </div>
          <ul className="rounded-lg border border-border divide-y divide-border max-h-56 overflow-y-auto">
            {runs.slice(0, 30).map((run) => (
              <li key={run.id} className="flex items-center gap-2 px-3 py-1.5 text-[11px]">
                {run.ok ? <CheckCircle2 size={12} className="text-accent-green shrink-0" /> : <XCircle size={12} className="text-accent-red shrink-0" />}
                <span className="text-text-muted shrink-0 w-20">{formatAgo(run.at)}</span>
                <span className="font-medium text-text-primary shrink-0 max-w-[180px] truncate">{run.ruleName}</span>
                <span className="text-text-secondary truncate" title={run.message}>
                  {run.message}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {editing && (
        <RuleEditor
          rule={editing === 'new' ? null : editing}
          jobs={jobs}
          onClose={() => setEditing(null)}
          onOpenScript={(id, name) => {
            useFileSystemStore.getState().addMacroEditorTab(id, name);
            onCloseSettings();
          }}
        />
      )}
    </div>
  );
}

function RuleEditor({
  rule,
  jobs,
  onClose,
  onOpenScript,
}: {
  rule: AutomationRule | null;
  jobs: SyncJob[];
  onClose: () => void;
  onOpenScript: (id: string, name: string) => void;
}) {
  const scripts = useMacroStore((s) => s.scripts);
  const profiles = useConnectionStore((s) => s.profiles);
  const saveRule = useAutomationStore((s) => s.saveRule);
  const [name, setName] = useState(rule?.name ?? '');
  const [event, setEvent] = useState<AutomationEventType>(rule?.event ?? 'transfer_failed');
  const [profileId, setProfileId] = useState(rule?.profileId ?? '');
  const [filePattern, setFilePattern] = useState(rule?.filePattern ?? '');
  const [jobId, setJobId] = useState(rule?.jobId ?? '');
  const [jobStatus, setJobStatus] = useState(rule?.jobStatus ?? 'any');
  const [actionType, setActionType] = useState<AutomationAction['type']>(rule?.action.type ?? 'notify');
  const [scriptId, setScriptId] = useState(rule?.action.type === 'run_script' ? rule.action.scriptId : scripts[0]?.id ?? '');
  const [message, setMessage] = useState(
    rule && rule.action.type !== 'run_script' ? rule.action.message : DEFAULT_MESSAGES[rule?.event ?? 'transfer_failed']
  );
  const [url, setUrl] = useState(rule?.action.type === 'webhook' ? rule.action.url : '');
  const [error, setError] = useState<string | null>(null);

  const fields = useMemo(() => EVENT_FIELDS[event], [event]);

  const changeEvent = (e: AutomationEventType) => {
    // Keep a message the user wrote; replace one of ours.
    if (Object.values(DEFAULT_MESSAGES).includes(message)) setMessage(DEFAULT_MESSAGES[e]);
    setEvent(e);
  };

  const newScript = () => {
    const id = crypto.randomUUID();
    const scriptName = name.trim() || `${EVENT_LABELS[event]} script`;
    useMacroStore.getState().saveScript({
      id,
      name: scriptName,
      code: [
        `// Runs when: ${EVENT_LABELS[event].toLowerCase()}.`,
        `// fp.event has: ${fields.join(', ')}.`,
        "fp.log('Event:', fp.event);",
        '',
      ].join('\n'),
    });
    setScriptId(id);
  };

  const save = () => {
    setError(null);
    let action: AutomationAction;
    if (actionType === 'run_script') {
      if (!scriptId) return setError('Choose a script, or create one.');
      action = { type: 'run_script', scriptId };
    } else if (actionType === 'webhook') {
      if (!/^https?:\/\//i.test(url.trim())) return setError('Enter the webhook URL (https://…).');
      action = { type: 'webhook', url: url.trim(), message };
    } else {
      action = { type: 'notify', message };
    }
    saveRule({
      id: rule?.id ?? crypto.randomUUID(),
      name: name.trim() || EVENT_LABELS[event],
      enabled: rule?.enabled ?? true,
      event,
      profileId: isConnectionEvent(event) && profileId ? profileId : null,
      filePattern: isTransferEvent(event) ? filePattern.trim() : '',
      jobId: event === 'job_finished' && jobId ? jobId : null,
      jobStatus: event === 'job_finished' ? (jobStatus as AutomationRule['jobStatus']) : 'any',
      action,
    });
    onClose();
  };

  const label = (text: string) => <span className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">{text}</span>;

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-[80] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div className="relative w-full max-w-lg max-h-[90vh] flex flex-col rounded-xl border border-border bg-surface-1 shadow-2xl text-left">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-border">
          <h3 className="text-sm font-semibold text-text-primary">{rule ? 'Edit automation' : 'New automation'}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className={iconBtn}>
            <X size={16} />
          </button>
        </div>
        <div className="p-5 space-y-4 overflow-y-auto">
          <label className="block space-y-1.5">
            {label('Name')}
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={EVENT_LABELS[event]} className={`${inputCls} w-full`} />
          </label>

          <div className="space-y-1.5">
            {label('When')}
            <select value={event} onChange={(e) => changeEvent(e.target.value as AutomationEventType)} className={`${inputCls} w-full`}>
              {(Object.keys(EVENT_LABELS) as AutomationEventType[]).map((e) => (
                <option key={e} value={e}>
                  {EVENT_LABELS[e]}
                </option>
              ))}
            </select>
            {isConnectionEvent(event) && (
              <select value={profileId} onChange={(e) => setProfileId(e.target.value)} className={`${inputCls} w-full`} aria-label="Only for connection">
                <option value="">on any connection</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    only on {p.name}
                  </option>
                ))}
              </select>
            )}
            {isTransferEvent(event) && (
              <input
                value={filePattern}
                onChange={(e) => setFilePattern(e.target.value)}
                placeholder="only these files, e.g. *.csv, report-*.pdf (empty = all)"
                className={`${inputCls} w-full font-mono`}
                aria-label="Only files matching"
              />
            )}
            {event === 'job_finished' && (
              <div className="flex gap-2">
                <select value={jobId} onChange={(e) => setJobId(e.target.value)} className={`${inputCls} flex-1`} aria-label="Job">
                  <option value="">any job</option>
                  {jobs.map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.name}
                    </option>
                  ))}
                </select>
                <select value={jobStatus} onChange={(e) => setJobStatus(e.target.value as 'any')} className={`${inputCls} w-44`} aria-label="Result">
                  <option value="any">whatever the result</option>
                  <option value="success">only when it succeeded</option>
                  <option value="problem">only when it had problems</option>
                </select>
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            {label('Then')}
            <div className="inline-flex rounded-md border border-border overflow-hidden">
              {(
                [
                  ['notify', 'Show a notification', Bell],
                  ['webhook', 'Send a webhook', Webhook],
                  ['run_script', 'Run a script', Code2],
                ] as [AutomationAction['type'], string, typeof Bell][]
              ).map(([t, text, Icon]) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setActionType(t)}
                  className={`inline-flex items-center gap-1 h-7 px-2.5 text-xs border-none cursor-pointer ${
                    actionType === t ? 'bg-brand-500 text-white font-semibold' : 'bg-surface-1 text-text-secondary hover:text-text-primary'
                  }`}
                >
                  <Icon size={12} /> {text}
                </button>
              ))}
            </div>
            {actionType === 'webhook' && (
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://hooks.slack.com/services/… or a Discord / Teams webhook"
                className={`${inputCls} w-full font-mono`}
                aria-label="Webhook URL"
              />
            )}
            {actionType !== 'run_script' ? (
              <>
                <input value={message} onChange={(e) => setMessage(e.target.value)} className={`${inputCls} w-full`} aria-label="Message" />
                <p className="text-[11px] text-text-muted">
                  You can use: {fields.map((f) => `{${f}}`).join(' ')}
                </p>
              </>
            ) : (
              <>
                <div className="flex gap-2">
                  <select value={scriptId} onChange={(e) => setScriptId(e.target.value)} className={`${inputCls} flex-1`} aria-label="Script">
                    {scripts.length === 0 && <option value="">No scripts yet</option>}
                    {scripts.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <button type="button" onClick={newScript} className={btnCls}>
                    <Plus size={12} /> New script
                  </button>
                  {scriptId && (
                    <button
                      type="button"
                      className={btnCls}
                      onClick={() => {
                        save();
                        const s = useMacroStore.getState().scripts.find((x) => x.id === scriptId);
                        if (s) onOpenScript(s.id, s.name);
                      }}
                    >
                      <Pencil size={12} /> Edit
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-text-muted">
                  The script gets <code>fp.event</code> with: {fields.join(', ')}.
                </p>
              </>
            )}
          </div>

          {error && <p className="text-xs text-accent-red">{error}</p>}
        </div>
        <div className="flex justify-end gap-2 px-5 py-3 border-t border-border">
          <button type="button" onClick={onClose} className={`${btnCls} h-8 px-3`}>
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            className="h-8 px-4 rounded-md bg-brand-500 hover:bg-brand-400 text-white text-xs font-semibold border-none cursor-pointer"
          >
            {rule ? 'Save' : 'Create'}
          </button>
        </div>
      </div>
    </div>
  );
}
