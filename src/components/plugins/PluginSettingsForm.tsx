/**
 * A plugin's settings: grouped fields with a hint and a link under them,
 * choices the plugin may fill in itself, secrets kept in the keychain (with
 * show / hide), saved as you type. Plugins with a Test get a button that says
 * what works and what to fix.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { invoke } from '@tauri-apps/api/core';
import { CircleAlert, CircleCheck, ExternalLink, Eye, EyeOff, FlaskConical, Loader2, RefreshCw } from 'lucide-react';
import { pluginSettingChoices, runPluginCheck, usePluginStore } from '../../stores/pluginStore';
import { settingValue, useSetupState, writeSetting, type CheckResult, type RegisteredSetting, type SettingChoice } from '../../lib/pluginSettings';
import { Switch } from '../layout/settings/PreferencesCards';

const inputCls =
  'w-full h-8 px-2.5 rounded-lg bg-surface-1 border border-border text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500';

/** Saving waits for a pause in typing (secrets go to the keychain, once). */
const SAVE_DELAY_MS = 400;

function Hint({ s }: { s: RegisteredSetting }) {
  if (!s.help && !s.link) return null;
  return (
    <p className="m-0 text-[11px] leading-relaxed text-text-muted">
      {s.help}
      {s.help && s.link && ' '}
      {s.link && (
        <button
          type="button"
          onClick={() => openUrl(s.link!.url).catch(() => {})}
          title={s.link.url}
          className="inline-flex items-center gap-0.5 p-0 border-none bg-transparent text-[11px] font-semibold text-brand-400 hover:underline cursor-pointer"
        >
          {s.link.label} <ExternalLink size={10} />
        </button>
      )}
    </p>
  );
}

function Choices({ s, value, onChange, id, savedRev }: { s: RegisteredSetting; value: string; onChange: (v: string) => void; id: string; savedRev: number }) {
  const [loaded, setLoaded] = useState<SettingChoice[] | null>(s.dynamicOptions ? null : (s.options ?? []));
  const [error, setError] = useState('');
  const [rev, setRev] = useState(0);
  useEffect(() => {
    if (!s.dynamicOptions) return;
    let gone = false;
    setLoaded(null);
    setError('');
    pluginSettingChoices(s.pluginId, s.key)
      .then((c) => !gone && setLoaded(c))
      .catch((e) => {
        if (gone) return;
        setLoaded([]);
        setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      gone = true;
    };
    // Again when another setting was saved: the list may depend on it (a token).
  }, [s.pluginId, s.key, s.dynamicOptions, rev, savedRev]);
  const choices = loaded ?? [];
  // A saved value the list no longer has still shows (not silently another one).
  const list = value && !choices.some((c) => c.value === value) ? [{ value, label: value }, ...choices] : choices;
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5">
        <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={`${inputCls} cursor-pointer`} disabled={loaded === null}>
          <option value="">{loaded === null ? 'Loading…' : list.length ? 'Choose…' : 'Nothing to choose from yet'}</option>
          {list.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
        {s.dynamicOptions && (
          <button
            type="button"
            onClick={() => setRev((r) => r + 1)}
            title="Load the choices again"
            aria-label={`Load the choices for ${s.label} again`}
            className="shrink-0 w-8 h-8 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-text-secondary inline-flex items-center justify-center cursor-pointer"
          >
            {loaded === null ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
          </button>
        )}
      </div>
      {error && <p className="m-0 text-[11px] text-accent-red">{error}</p>}
    </div>
  );
}

function SecretInput({ value, onChange, id, placeholder }: { value: string; onChange: (v: string) => void; id: string; placeholder?: string }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <input
        id={id}
        type={shown ? 'text' : 'password'}
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        className={`${inputCls} pr-8 font-mono`}
      />
      <button
        type="button"
        onClick={() => setShown((v) => !v)}
        title={shown ? 'Hide' : 'Show'}
        aria-label={shown ? 'Hide' : 'Show'}
        className="absolute right-1 top-1 w-6 h-6 rounded-md inline-flex items-center justify-center text-text-muted hover:text-text-primary bg-transparent border-none cursor-pointer"
      >
        {shown ? <EyeOff size={13} /> : <Eye size={13} />}
      </button>
    </div>
  );
}

function CheckPanel({ pluginId, flush }: { pluginId: string; flush: () => Promise<void> }) {
  const [state, setState] = useState<'idle' | 'running' | 'done'>('idle');
  const [result, setResult] = useState<CheckResult | null>(null);
  const run = async () => {
    setState('running');
    // What was just typed is saved first, so the test uses it.
    await flush();
    setResult(await runPluginCheck(pluginId));
    setState('done');
  };
  return (
    <div className="pt-3 mt-1 border-t border-border space-y-2.5">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => void run()}
          disabled={state === 'running'}
          className="h-8 px-3 rounded-lg border border-border bg-surface-1 hover:bg-surface-hover text-xs font-semibold text-text-primary inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
        >
          {state === 'running' ? <Loader2 size={13} className="animate-spin" /> : <FlaskConical size={13} />}
          {state === 'running' ? 'Testing…' : 'Test settings'}
        </button>
        {state === 'idle' && <span className="text-[11px] text-text-muted">Checks that the settings work, without changing anything.</span>}
      </div>
      {state === 'done' && result && (
        <div
          role="status"
          className={`rounded-lg border px-3 py-2.5 text-xs ${result.ok ? 'border-accent-green/30 bg-accent-green/8' : 'border-accent-red/30 bg-accent-red/8'}`}
        >
          <div className="flex items-start gap-2">
            {result.ok ? <CircleCheck size={14} className="text-accent-green shrink-0 mt-px" /> : <CircleAlert size={14} className="text-accent-red shrink-0 mt-px" />}
            <div className="min-w-0 flex-1">
              <p className="m-0 font-semibold text-text-primary break-words">{result.message}</p>
              {result.details.length > 0 && (
                <ul className="m-0 mt-1.5 pl-4 space-y-0.5 text-text-secondary">
                  {result.details.map((d, i) => (
                    <li key={i} className="break-words">
                      {d}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** The settings a plugin registered, saved as the user types. */
export function PluginSettingsForm({ pluginId, stacked = false }: { pluginId: string; stacked?: boolean }) {
  const all = usePluginStore((s) => s.registeredSettings);
  const hasCheck = usePluginStore((s) => s.registeredChecks.includes(pluginId));
  const settings = useMemo(() => all.filter((s) => s.pluginId === pluginId), [all, pluginId]);
  const [values, setValues] = useState<Record<string, string> | null>(null);
  // Bumped when a setting other than a list was saved: plugin-filled lists load again.
  const [savedRev, setSavedRev] = useState(0);
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  useEffect(() => {
    let gone = false;
    (async () => {
      const map: Record<string, string> = {};
      for (const s of settings) map[s.key] = await settingValue(s);
      if (!gone) setValues(map);
    })();
    return () => {
      gone = true;
    };
  }, [settings]);

  // Typed values not saved yet: saved after a pause, before a test, and when the form goes away.
  const pending = useRef<Record<string, () => Promise<void>>>({});
  const flush = async () => {
    for (const t of Object.values(timers.current)) clearTimeout(t);
    await Promise.all(Object.values(pending.current).map((write) => write()));
  };
  useEffect(
    () => () => {
      void flush();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const save = (s: RegisteredSetting, value: string) => {
    setValues((v) => ({ ...(v ?? {}), [s.key]: value }));
    clearTimeout(timers.current[s.key]);
    const write = () => {
      delete pending.current[s.key];
      return writeSetting(pluginId, s.key, value, s.type)
        .then(() => {
          if (s.type !== 'select') setSavedRev((r) => r + 1);
          return useSetupState.getState().check(pluginId, usePluginStore.getState().registeredSettings);
        })
        .catch((err) => console.error('Failed to save plugin setting:', err));
    };
    pending.current[s.key] = write;
    timers.current[s.key] = setTimeout(() => void write(), s.type === 'boolean' || s.type === 'select' ? 0 : SAVE_DELAY_MS);
  };

  if (settings.length === 0) return <p className="text-[12px] text-text-muted m-0">This plugin has no settings.</p>;
  if (!values) {
    return (
      <p className="m-0 flex items-center gap-1.5 text-xs text-text-muted">
        <Loader2 size={12} className="animate-spin" /> Loading…
      </p>
    );
  }

  // Fields of one group together, in the order the groups first appear.
  const groups: { name?: string; items: RegisteredSetting[] }[] = [];
  for (const s of settings) {
    const g = groups.find((x) => x.name === s.group);
    if (g) g.items.push(s);
    else groups.push({ name: s.group, items: [s] });
  }

  return (
    <div className="space-y-5">
      {groups.map((g, gi) => (
        <section key={g.name ?? `g${gi}`} className="space-y-3">
          {g.name && <h3 className="m-0 text-[11px] font-bold uppercase tracking-wider text-text-muted">{g.name}</h3>}
          <div className={`grid gap-x-4 gap-y-3.5 ${stacked ? '' : '@2xl:grid-cols-2'}`}>
            {g.items.map((s) => {
              const value = values[s.key] ?? '';
              const id = `ps-${s.pluginId}-${s.key}`;
              const empty = s.required && !value.trim();
              const wide = s.type === 'textarea' || (!!s.help && s.help.length > 90);
              const label = (
                <label htmlFor={id} className="flex items-center gap-1 text-[12px] font-semibold text-text-secondary">
                  {s.label}
                  {s.required && (
                    <span className={empty ? 'text-accent-red' : 'text-text-muted'} title="Needed" aria-label="(needed)">
                      *
                    </span>
                  )}
                </label>
              );
              if (s.type === 'boolean') {
                return (
                  <div key={s.key} className={`space-y-1 ${wide ? '@2xl:col-span-2' : ''}`}>
                    <div className="flex items-center justify-between gap-3 px-3 h-9 rounded-lg bg-surface-1 border border-border">
                      <span className="text-[12px] font-semibold text-text-primary">{s.label}</span>
                      <Switch checked={value === 'true'} onChange={(on) => save(s, String(on))} label={s.label} />
                    </div>
                    <Hint s={s} />
                  </div>
                );
              }
              return (
                <div key={s.key} className={`space-y-1 min-w-0 ${wide ? '@2xl:col-span-2' : ''}`}>
                  {label}
                  {s.type === 'password' ? (
                    <SecretInput id={id} value={value} placeholder={s.placeholder} onChange={(v) => save(s, v)} />
                  ) : s.type === 'select' ? (
                    <Choices s={s} id={id} value={value} onChange={(v) => save(s, v)} savedRev={savedRev} />
                  ) : s.type === 'program' ? (
                    <div className="flex gap-1.5">
                      <input
                        id={id}
                        type="text"
                        value={value}
                        placeholder={s.placeholder ?? 'Found by itself'}
                        spellCheck={false}
                        onChange={(e) => save(s, e.target.value)}
                        className={`${inputCls} font-mono text-[11.5px]`}
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          const picked = await invoke<string | null>('pick_file', { title: `Choose ${s.label}`, directory: null }).catch(() => null);
                          if (picked) save(s, picked);
                        }}
                        className="shrink-0 h-8 px-3 rounded-md border border-border bg-surface-1 hover:bg-surface-hover text-xs font-semibold text-text-primary cursor-pointer"
                      >
                        Browse…
                      </button>
                    </div>
                  ) : s.type === 'textarea' ? (
                    <textarea
                      id={id}
                      value={value}
                      placeholder={s.placeholder}
                      onChange={(e) => save(s, e.target.value)}
                      rows={4}
                      className={`${inputCls} h-auto py-2 leading-relaxed resize-y`}
                    />
                  ) : (
                    <input
                      id={id}
                      type={s.type === 'number' ? 'number' : 'text'}
                      value={value}
                      placeholder={s.placeholder}
                      spellCheck={false}
                      onChange={(e) => save(s, e.target.value)}
                      className={inputCls}
                    />
                  )}
                  <Hint s={s} />
                </div>
              );
            })}
          </div>
        </section>
      ))}
      {hasCheck && <CheckPanel pluginId={pluginId} flush={flush} />}
    </div>
  );
}
