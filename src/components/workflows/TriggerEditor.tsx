import { useEffect, useId, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Hand, CalendarClock, Zap, Keyboard, X, FolderInput } from 'lucide-react';
import { Select } from '../ui/Select';
import { Switch } from '../layout/settings/PreferencesCards';
import { useConnectionStore } from '../../stores/connectionStore';
import { EVENT_LABELS, type AutomationEventType } from '../../stores/automationStore';
import {
  DAY_SHORT,
  DEFAULT_SPEC,
  HOUR_INTERVALS,
  MINUTE_INTERVALS,
  describeSchedule,
  formatWhen,
  fromCron,
  toCron,
  type Frequency,
  type ScheduleSpec,
} from '../../lib/schedule';
import { parseCron } from '../../lib/workflows/cron';
import type { Trigger } from '../../lib/workflows/types';
import { FieldLabel, inputCls, LocationField } from './fields';
import { DEFAULT_SERVER_MINUTES } from '../../lib/workflows/folderWatch';

const KINDS: { type: Trigger['type']; label: string; hint: string; icon: typeof Hand }[] = [
  { type: 'manual', label: 'By hand', hint: 'A button, a shortcut or the right-click menu', icon: Hand },
  { type: 'schedule', label: 'On a schedule', hint: 'Every day at 02:00, every Monday…', icon: CalendarClock },
  { type: 'event', label: 'When something happens', hint: 'An upload finishes, a server connects…', icon: Zap },
  { type: 'folder', label: 'When files appear in a folder', hint: 'An inbox here or on a server: each new file starts a run', icon: FolderInput },
];

const TRANSFER_EVENTS: AutomationEventType[] = ['upload_completed', 'download_completed', 'transfer_failed'];
const CONNECTION_EVENTS: AutomationEventType[] = ['connected', 'disconnected', ...TRANSFER_EVENTS];

/** "Ctrl+Alt+B" from a key press, or null for a key that can't be a shortcut. */
export function shortcutFromEvent(e: { key: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }): string | null {
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return null;
  if (!e.ctrlKey && !e.altKey && !e.metaKey) return null;
  const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  return [e.ctrlKey && 'Ctrl', e.metaKey && 'Cmd', e.altKey && 'Alt', e.shiftKey && 'Shift', key].filter(Boolean).join('+');
}

export function TriggerEditor({ trigger, onChange }: { trigger: Trigger; onChange: (t: Trigger) => void }) {
  const groupId = useId();
  const setKind = (type: Trigger['type']) => {
    if (type === trigger.type) return;
    if (type === 'manual') onChange({ type: 'manual' });
    else if (type === 'schedule') onChange({ type: 'schedule', cron: DEFAULT_SPEC.cron, runMissed: true });
    else if (type === 'folder') onChange({ type: 'folder', folder: { connection: 'local', path: '' } });
    else onChange({ type: 'event', event: 'upload_completed' });
  };
  return (
    <div className="space-y-4">
      <div role="radiogroup" aria-labelledby={groupId} className="space-y-1.5">
        <span id={groupId} className="block text-[11px] font-semibold text-text-secondary">
          Start it
        </span>
        {KINDS.map((k) => {
          const on = trigger.type === k.type;
          const Icon = k.icon;
          return (
            <button
              key={k.type}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              onClick={() => setKind(k.type)}
              onKeyDown={(e) => {
                const i = KINDS.findIndex((x) => x.type === trigger.type);
                if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
                  e.preventDefault();
                  setKind(KINDS[(i + 1) % KINDS.length].type);
                } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
                  e.preventDefault();
                  setKind(KINDS[(i + KINDS.length - 1) % KINDS.length].type);
                }
              }}
              className={`w-full flex items-center gap-2.5 text-left px-3 py-2 rounded-lg border cursor-pointer ${
                on ? 'border-brand-500 bg-brand-500/10' : 'border-border bg-surface-1 hover:bg-surface-hover'
              }`}
            >
              <Icon size={15} className={on ? 'text-brand-500' : 'text-text-muted'} aria-hidden />
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-text-primary">{k.label}</span>
                <span className="block text-[11px] text-text-muted">{k.hint}</span>
              </span>
            </button>
          );
        })}
      </div>

      {trigger.type === 'manual' && <ManualOptions trigger={trigger} onChange={onChange} />}
      {trigger.type === 'schedule' && <ScheduleOptions trigger={trigger} onChange={onChange} />}
      {trigger.type === 'event' && <EventOptions trigger={trigger} onChange={onChange} />}
      {trigger.type === 'folder' && <FolderOptions trigger={trigger} onChange={onChange} />}
    </div>
  );
}

function ManualOptions({ trigger, onChange }: { trigger: Extract<Trigger, { type: 'manual' }>; onChange: (t: Trigger) => void }) {
  const [recording, setRecording] = useState(false);
  return (
    <div className="space-y-3 pt-3 border-t border-border">
      <ToggleRow
        label="Offer it when right-clicking files"
        help="Runs once for each selected file: use {file}, {path} and “The trigger's server”."
        checked={!!trigger.inFileMenu}
        onChange={(inFileMenu) => onChange({ ...trigger, inFileMenu })}
      />
      <ToggleRow
        label="Show it in the SSH terminal"
        help="A button in the terminal's quick commands types its SSH commands into the terminal."
        checked={!!trigger.inTerminal}
        onChange={(inTerminal) => onChange({ ...trigger, inTerminal })}
      />
      <FieldLabel label="Keyboard shortcut" help="Use Ctrl+Alt with a letter, e.g. Ctrl+Alt+B, so it doesn't clash with FilePilot's own keys.">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setRecording(true)}
            onBlur={() => setRecording(false)}
            onKeyDown={(e) => {
              if (!recording) return;
              if (e.key === 'Escape') {
                setRecording(false);
                return;
              }
              const shortcut = shortcutFromEvent(e);
              if (!shortcut) return;
              e.preventDefault();
              e.stopPropagation();
              onChange({ ...trigger, shortcut });
              setRecording(false);
            }}
            className={`h-8 px-3 rounded-lg border text-xs flex items-center gap-2 cursor-pointer ${
              recording ? 'border-brand-500 text-brand-500 bg-brand-500/10' : 'border-border bg-surface-1 text-text-primary hover:bg-surface-hover'
            }`}
          >
            <Keyboard size={13} aria-hidden />
            {recording ? 'Press the keys…' : trigger.shortcut ? <kbd className="font-mono">{trigger.shortcut}</kbd> : 'Set a shortcut'}
          </button>
          {trigger.shortcut && !recording && (
            <button
              type="button"
              onClick={() => onChange({ ...trigger, shortcut: undefined })}
              aria-label="Remove the shortcut"
              title="Remove the shortcut"
              className="w-7 h-7 rounded-md flex items-center justify-center text-text-muted hover:text-accent-red hover:bg-surface-hover border-none bg-transparent cursor-pointer"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </FieldLabel>
    </div>
  );
}

const FREQUENCIES: [Frequency, string][] = [
  ['minutes', 'Every few minutes'],
  ['hourly', 'Hourly'],
  ['daily', 'Daily'],
  ['weekly', 'Weekly'],
  ['monthly', 'Monthly'],
  ['custom', 'Custom'],
];

function ScheduleOptions({ trigger, onChange }: { trigger: Extract<Trigger, { type: 'schedule' }>; onChange: (t: Trigger) => void }) {
  const spec = fromCron(trigger.cron);
  const set = (next: Partial<ScheduleSpec>) => {
    const merged = { ...spec, ...next };
    onChange({ ...trigger, cron: merged.frequency === 'custom' ? merged.cron : toCron(merged) });
  };
  const [nextRuns, setNextRuns] = useState<string[]>([]);
  let error: string | null = null;
  try {
    parseCron(trigger.cron);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  useEffect(() => {
    if (error) return;
    let alive = true;
    invoke<string[]>('preview_schedule', { schedule: trigger.cron, count: 3 })
      .then((r) => alive && setNextRuns(Array.isArray(r) ? r : []))
      .catch(() => alive && setNextRuns([]));
    return () => {
      alive = false;
    };
  }, [trigger.cron, error]);

  const two = (n: number) => String(n).padStart(2, '0');
  const num = (value: number, onPick: (n: number) => void, options: number[], label: (n: number) => string, aria: string) => (
    <Select value={value} onChange={onPick} size="sm" fullWidth={false} aria-label={aria} options={options.map((n) => ({ value: n, label: label(n) }))} />
  );
  const range = (n: number, start = 0) => Array.from({ length: n }, (_, i) => i + start);
  const at = (
    <span className="inline-flex items-center gap-1">
      at {num(spec.hour, (hour) => set({ hour }), range(24), two, 'Hour')}:{num(spec.minute, (minute) => set({ minute }), range(60), two, 'Minute')}
    </span>
  );

  return (
    <div className="space-y-3 pt-3 border-t border-border">
      <div className="flex flex-wrap gap-1" role="group" aria-label="How often">
        {FREQUENCIES.map(([f, label]) => (
          <button
            key={f}
            type="button"
            aria-pressed={spec.frequency === f}
            onClick={() =>
              set({
                frequency: f,
                every: f === 'minutes' ? 15 : f === 'hourly' ? 1 : spec.every,
                cron: f === 'custom' ? trigger.cron : spec.cron,
              })
            }
            className={`h-7 px-2.5 rounded-md text-[11px] border cursor-pointer ${
              spec.frequency === f ? 'bg-brand-500/15 border-brand-500 text-text-primary font-semibold' : 'bg-surface-1 border-border text-text-secondary hover:text-text-primary'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-2 flex-wrap text-xs text-text-secondary">
        {spec.frequency === 'minutes' && (
          <>
            Every {num(spec.every, (every) => set({ every }), MINUTE_INTERVALS, String, 'Minutes')} minutes
          </>
        )}
        {spec.frequency === 'hourly' && (
          <>
            Every {num(spec.every, (every) => set({ every }), HOUR_INTERVALS, String, 'Hours')} hour(s) at minute{' '}
            {num(spec.minute, (minute) => set({ minute }), range(60), two, 'Minute')}
          </>
        )}
        {spec.frequency === 'daily' && <>Every day {at}</>}
        {spec.frequency === 'weekly' && (
          <>
            <span className="inline-flex gap-1" role="group" aria-label="Days">
              {DAY_SHORT.map((d, i) => {
                const on = spec.days.includes(i);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    onClick={() => set({ days: on ? spec.days.filter((x) => x !== i) : [...spec.days, i] })}
                    className={`h-7 w-9 rounded-md text-[11px] border cursor-pointer ${on ? 'bg-brand-500 border-brand-500 text-white font-semibold' : 'bg-surface-1 border-border text-text-secondary'}`}
                  >
                    {d}
                  </button>
                );
              })}
            </span>
            {at}
          </>
        )}
        {spec.frequency === 'monthly' && (
          <>
            On day {num(spec.dayOfMonth, (dayOfMonth) => set({ dayOfMonth }), range(31, 1), String, 'Day of month')} {at}
          </>
        )}
        {spec.frequency === 'custom' && (
          <input
            value={trigger.cron}
            onChange={(e) => onChange({ ...trigger, cron: e.target.value })}
            placeholder="0 2 * * 1-5"
            aria-label="Cron schedule: minute hour day month weekday"
            className={`${inputCls} font-mono w-44`}
          />
        )}
      </div>
      {error ? (
        <p className="text-[11px] text-accent-red" role="alert">
          {error}
        </p>
      ) : (
        <p className="text-[11px] text-text-muted">
          {describeSchedule(trigger.cron)}
          {nextRuns.length > 0 && ` · next: ${nextRuns.map((r) => formatWhen(r)).join(', ')}`}
        </p>
      )}
      <ToggleRow
        label="Run a missed run when FilePilot starts"
        help="Workflows only run while FilePilot is open. With this on, a run missed while it was closed happens once at the next start."
        checked={!!trigger.runMissed}
        onChange={(runMissed) => onChange({ ...trigger, runMissed })}
      />
    </div>
  );
}

function EventOptions({ trigger, onChange }: { trigger: Extract<Trigger, { type: 'event' }>; onChange: (t: Trigger) => void }) {
  const profiles = useConnectionStore((s) => s.profiles);
  return (
    <div className="space-y-3 pt-3 border-t border-border">
      <FieldLabel label="When">
        <Select
          value={trigger.event}
          onChange={(event) => onChange({ type: 'event', event, profileId: trigger.profileId, filePattern: trigger.filePattern })}
          options={(Object.keys(EVENT_LABELS) as AutomationEventType[]).filter((e) => e !== 'job_finished').map((e) => ({ value: e, label: EVENT_LABELS[e] }))}
          size="sm"
          aria-label="When"
        />
      </FieldLabel>
      {CONNECTION_EVENTS.includes(trigger.event) && (
        <FieldLabel label="On">
          <Select
            value={trigger.profileId ?? ''}
            onChange={(profileId) => onChange({ ...trigger, profileId: profileId || null })}
            options={[{ value: '', label: 'Any server' }, ...profiles.map((p) => ({ value: p.id, label: p.name, group: 'Saved connections' }))]}
            size="sm"
            aria-label="On which server"
          />
        </FieldLabel>
      )}
      {TRANSFER_EVENTS.includes(trigger.event) && (
        <FieldLabel label="Only files like" help="Leave empty for every file. Several with commas: *.csv, *.xlsx">
          <input
            value={trigger.filePattern ?? ''}
            onChange={(e) => onChange({ ...trigger, filePattern: e.target.value })}
            placeholder="*.csv"
            className={inputCls}
            aria-label="Only files like"
          />
        </FieldLabel>
      )}
    </div>
  );
}

const SERVER_MINUTES = [1, 2, 5, 10, 15, 30, 60];

function FolderOptions({ trigger, onChange }: { trigger: Extract<Trigger, { type: 'folder' }>; onChange: (t: Trigger) => void }) {
  const server = trigger.folder.connection !== 'local';
  return (
    <div className="space-y-3 pt-3 border-t border-border">
      <LocationField
        label="The folder"
        help="Files already there when you turn the workflow on don't count. A file starts a run once it has finished arriving."
        pick="folder"
        value={trigger.folder}
        onChange={(folder) => onChange({ ...trigger, folder })}
        noActive
        place={{ hasTriggerConnection: false, inLoop: false }}
        ctx={{ trigger, inLoop: false, inputs: [] }}
      />
      <FieldLabel label="Only files like" help="Leave empty for every file. Several with commas: *.csv, *.pdf">
        <input
          value={trigger.pattern ?? ''}
          onChange={(e) => onChange({ ...trigger, pattern: e.target.value })}
          placeholder="*.csv"
          className={inputCls}
          aria-label="Only files like"
        />
      </FieldLabel>
      {server ? (
        <FieldLabel label="Check the server" help="Each check lists the folder once.">
          <Select
            value={trigger.everyMinutes ?? DEFAULT_SERVER_MINUTES}
            onChange={(everyMinutes) => onChange({ ...trigger, everyMinutes })}
            options={SERVER_MINUTES.map((m) => ({ value: m, label: m === 1 ? 'Every minute' : `Every ${m} minutes` }))}
            size="sm"
            aria-label="How often to check the server"
          />
        </FieldLabel>
      ) : (
        <p className="text-[11px] text-text-muted">A folder on this computer is checked every 15 seconds.</p>
      )}
      <p className="text-[11px] text-text-muted leading-snug">
        Each new file runs the workflow once: use {'{file}'}, {'{path}'} and {'{folder}'}
        {server ? <>, with “The trigger's server” as the place</> : null}. Moving the file away and putting a new one with the same name there
        counts again.
      </p>
    </div>
  );
}

export function ToggleRow({ label, help, checked, onChange }: { label: string; help?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <span className="block text-[11px] font-semibold text-text-secondary">{label}</span>
        {help && <span className="block text-[11px] text-text-muted leading-snug mt-0.5">{help}</span>}
      </div>
      <Switch checked={checked} onChange={onChange} label={label} />
    </div>
  );
}
