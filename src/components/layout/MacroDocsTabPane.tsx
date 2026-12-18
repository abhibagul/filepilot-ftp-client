import { useRef, useState, type ReactNode } from 'react';
import { BookOpen, Sparkles, Hand, CalendarClock, Zap, FlaskConical, ShieldAlert, Braces, HelpCircle, Play, Code2, Workflow as WorkflowIcon, FolderInput } from 'lucide-react';
import { RECIPES } from '../../lib/workflows/recipes';
import { STEP_GROUPS, allSteps } from '../../lib/workflows/catalog';
import { ITEM_TOKENS, TIME_TOKENS } from '../../lib/workflows/tokens';
import { FP_API, signature } from '../../lib/fpApi';
import { EVENT_FIELDS, EVENT_LABELS, type AutomationEventType } from '../../stores/automationStore';
import { StepIcon } from '../workflows/fields';
import { openNewWorkflow } from '../workflows/NewWorkflowDialog';

/**
 * The Workflows guide. The step and fp references are made from the same
 * definitions the app uses (lib/workflows/catalog.ts, lib/fpApi.ts), so they
 * always match.
 */

const SECTIONS = [
  { id: 'start', label: 'What workflows do', icon: Sparkles },
  { id: 'first', label: 'Your first workflow', icon: Play },
  { id: 'triggers', label: 'What starts a workflow', icon: Zap },
  { id: 'steps', label: 'All the steps', icon: WorkflowIcon },
  { id: 'values', label: 'Values like {date}', icon: Braces },
  { id: 'safety', label: 'Test runs and safety', icon: FlaskConical },
  { id: 'code', label: 'Writing code (fp)', icon: Code2 },
  { id: 'faq', label: 'Questions', icon: HelpCircle },
] as const;

const card = 'bg-surface-3 border border-border rounded-2xl p-5 space-y-3';
const code = 'px-1 py-0.5 rounded bg-surface-2 border border-border font-mono text-[11px] text-text-primary';

const recipeGroup = (category: string) =>
  category === 'Alerts' ? 'Messages' : category === 'Websites' ? 'Server' : category === 'Backups' ? 'Find' : 'Files';

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={`guide-${id}`} aria-labelledby={`guide-${id}-title`} className="space-y-4 scroll-mt-4">
      <h2 id={`guide-${id}-title`} tabIndex={-1} className="text-lg font-bold text-text-primary focus:outline-none">
        {title}
      </h2>
      {children}
    </section>
  );
}

const P = ({ children }: { children: ReactNode }) => <p className="text-[13px] text-text-secondary leading-relaxed">{children}</p>;

const TRIGGERS: [typeof Hand, string, string][] = [
  [
    Hand,
    'By hand',
    'Click Run (or ▶ in the sidebar), use its keyboard shortcut, or run it from the command palette (Ctrl+K). Turn on “Offer it when right-clicking files” to run it on the files you select: {file} and {path} are the file, and “The trigger’s server” is where it is. “Show it in the SSH terminal” adds it to the terminal’s quick commands.',
  ],
  [
    CalendarClock,
    'On a schedule',
    'Every few minutes, hourly, daily at a time, on some weekdays, monthly, or a custom schedule. Workflows run while FilePilot is open; with “Run a missed run when FilePilot starts”, a run missed while it was closed happens once at the next start.',
  ],
  [
    Zap,
    'When something happens',
    'An upload or download finishes, a transfer fails, a server connects or disconnects, FilePilot starts. You can limit it to one server, or to files like *.csv. What happened is available as values: {file}, {server}, {error}…',
  ],
  [
    FolderInput,
    'When files appear in a folder',
    'An inbox on this computer (checked every 15 seconds) or on a server (every few minutes, as you choose). Each new file starts one run once it has finished arriving: {file}, {path} and {folder} are the file, and on a server “The trigger’s server” is where it is. Files already there when you turn it on don’t count; a file moved away and replaced by a new one with the same name counts again.',
  ],
];

const FAQ: [string, string][] = [
  ['Do workflows run when FilePilot is closed?', 'No. They run while FilePilot is open (it can stay in the background). A scheduled run missed while it was closed can run once at the next start.'],
  [
    'Where did my macros, automations and scheduled jobs go?',
    'They are workflows now, in the sidebar under Workflows, and run as before. The old ones are kept (scheduled jobs paused) in case you need them, under Transfers → Scheduler.',
  ],
  ['A step failed. What now?', 'Open the workflow: the step shows the error, and Runs → Log has the details. Fix the step and test-run again.'],
  [
    'Can a workflow ask me something?',
    'Yes, when you run it by hand: add questions in its settings (“Ask when run by hand”) and use the answers as {input.name}, or add an “Ask me” step for a yes/no question.',
  ],
  ['Can I add my own kinds of steps?', 'Plugins will be able to add steps, like “Clear Cloudflare cache”. Until then, “Run JavaScript” can do anything fp offers.'],
];

export function MacroDocsTabPane() {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState<string>('start');
  const go = (id: string) => {
    setCurrent(id);
    const el = bodyRef.current?.querySelector<HTMLElement>(`#guide-${id}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
  };

  return (
    <div className="flex-1 flex min-h-0 bg-surface-0 text-left text-text-primary">
      <nav aria-label="Guide contents" className="w-56 shrink-0 border-r border-border bg-surface-2/60 p-3 space-y-0.5 overflow-y-auto hidden md:block">
        <div className="flex items-center gap-2 px-2 pt-1 pb-3">
          <BookOpen size={15} className="text-brand-500" aria-hidden />
          <span className="text-sm font-bold">Workflows guide</span>
        </div>
        {SECTIONS.map((s) => {
          const Icon = s.icon;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => go(s.id)}
              aria-current={current === s.id ? 'true' : undefined}
              className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-xs border-none cursor-pointer ${
                current === s.id ? 'bg-brand-500/12 text-text-primary font-semibold' : 'bg-transparent text-text-secondary hover:bg-surface-hover hover:text-text-primary'
              }`}
            >
              <Icon size={13} aria-hidden className={current === s.id ? 'text-brand-500' : 'text-text-muted'} />
              {s.label}
            </button>
          );
        })}
      </nav>

      <div ref={bodyRef} className="flex-1 min-w-0 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-8 py-8 space-y-12">
          <Section id="start" title="What workflows do">
            <P>
              A workflow does a job for you: <b>when</b> something happens (you click Run, it’s 2 at night, an upload finishes), it{' '}
              <b>does</b> a list of steps (copy, sync, rename, delete, post to Slack…). You build it with blocks, or write it as code if
              you like. These are ready to use: pick one and fill in the blanks.
            </P>
            <div className="grid sm:grid-cols-2 gap-2">
              {RECIPES.map((r) => (
                <div key={r.id} className="flex items-start gap-3 p-3 rounded-xl border border-border bg-surface-3">
                  <StepIcon name={r.icon} group={recipeGroup(r.category)} />
                  <div className="min-w-0 flex-1">
                    <h3 className="text-xs font-bold text-text-primary">{r.title}</h3>
                    <p className="text-[11px] text-text-secondary leading-snug mt-0.5">{r.summary}</p>
                    <button
                      type="button"
                      onClick={() => openNewWorkflow(r.id)}
                      aria-label={`Use “${r.title}”`}
                      className="mt-1.5 text-[11px] font-semibold text-brand-500 hover:underline bg-transparent border-none p-0 cursor-pointer"
                    >
                      Use this
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </Section>

          <Section id="first" title="Your first workflow, in three minutes">
            <P>Let’s make one that tidies a folder: it deletes .tmp files older than a week.</P>
            <ol className="list-decimal pl-5 space-y-2 text-[13px] text-text-secondary leading-relaxed">
              <li>
                In the sidebar, open <b>Workflows</b> and click <b>+</b>, then <b>Start from scratch</b>.
              </li>
              <li>
                Click the <b>When</b> card. Leave it on <b>By hand</b> for now (later: <b>On a schedule</b>, every Sunday).
              </li>
              <li>
                Click <b>Add a step</b>, type <i>for each</i> and press Enter. On the right, choose <b>This computer</b>, pick the folder,
                write <span className={code}>*.tmp</span> under “Names like” and <span className={code}>7</span> under “Only if older
                than”.
              </li>
              <li>
                Inside it, click <b>Add a step</b> and choose <b>Delete</b>. It already says <span className={code}>{'{item.path}'}</span>:
                “the file For each found”.
              </li>
              <li>
                Click <b>Test run</b>. Below the steps you see each file it <i>would</i> delete. Nothing is deleted yet.
              </li>
              <li>
                Happy? Click <b>Run</b>. Every run is kept under <b>History</b>.
              </li>
            </ol>
            <P>
              Tip: drag steps from the <b>Blocks</b> list on the left onto the steps, move them with Alt+↑ / Alt+↓, and remove them with
              Delete. Ctrl+Z undoes.
            </P>
          </Section>

          <Section id="triggers" title="What starts a workflow">
            <div className="grid gap-2">
              {TRIGGERS.map(([Icon, title, text]) => (
                <div key={title} className={`${card} flex gap-3 !space-y-0`}>
                  <Icon size={16} className="text-brand-500 shrink-0 mt-0.5" aria-hidden />
                  <div>
                    <h3 className="text-xs font-bold text-text-primary">{title}</h3>
                    <p className="text-[12px] text-text-secondary leading-relaxed mt-1">{text}</p>
                  </div>
                </div>
              ))}
            </div>
          </Section>

          <Section id="steps" title="All the steps">
            <P>
              Every step reads as a sentence in the editor. A place is “where” (this computer, a saved connection, the trigger’s server,
              or where the file of a For each is) plus a path. If a step fails, the workflow stops, unless you set that step to “Note
              the problem and go on”.
            </P>
            {STEP_GROUPS.map((g) => {
              const steps = allSteps().filter((s) => s.group === g.id);
              if (steps.length === 0) return null;
              return (
                <div key={g.id} className="space-y-2">
                  <h3 className="text-[11px] font-bold uppercase tracking-wider text-text-muted">
                    {g.label} <span className="normal-case font-normal tracking-normal">· {g.description}</span>
                  </h3>
                  <div className="rounded-2xl border border-border divide-y divide-border bg-surface-3">
                    {steps.map((s) => (
                      <div key={s.kind} className="flex gap-3 p-4">
                        <StepIcon name={s.icon} group={s.group} />
                        <div className="min-w-0 space-y-1">
                          <h4 className="text-xs font-bold text-text-primary">{s.title}</h4>
                          <p className="text-[12px] text-text-secondary leading-relaxed">{s.description}</p>
                          {s.fields.some((f) => f.type !== 'code') && (
                            <p className="text-[11px] text-text-muted leading-relaxed">
                              Asks for:{' '}
                              {s.fields
                                .filter((f) => f.type !== 'code')
                                .map((f) => f.label.toLowerCase())
                                .join(' · ')}
                            </p>
                          )}
                          {s.changes && <p className="text-[11px] text-text-muted">Changes files or servers: a test run only says what it would do.</p>}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </Section>

          <Section id="values" title="Values like {date}">
            <P>
              In names, paths and messages you can put values in braces. The <span className={code}>{'{ }'}</span> button next to a field
              lists the ones that work there. A value FilePilot doesn’t know stays as it is, so a typo shows in the test run.
            </P>
            <TokenTable title="Date and time" rows={TIME_TOKENS} />
            <P>
              Any date can be written your way: <span className={code}>{'{date:dd.MM.yyyy}'}</span>,{' '}
              <span className={code}>{'{item.modified:yyyy-MM}'}</span>. Letters: yyyy year, MM month, dd day, HH hour, mm minute, ss second,
              dddd weekday, MMMM month name.
            </P>
            <TokenTable title="Inside For each: the file it found" rows={ITEM_TOKENS} />
            <div className="space-y-2">
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-text-muted">What happened (When something happens)</h3>
              <div className="rounded-2xl border border-border divide-y divide-border bg-surface-3">
                {(Object.keys(EVENT_LABELS) as AutomationEventType[]).map((e) => (
                  <div key={e} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-2.5">
                    <span className="text-xs text-text-primary w-56 shrink-0">{EVENT_LABELS[e]}</span>
                    <span className="flex flex-wrap gap-1">
                      {EVENT_FIELDS[e]
                        .filter((f) => f !== 'connectionId')
                        .map((f) => (
                          <code key={f} className={code}>{`{${f}}`}</code>
                        ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
            <P>
              Also: <span className={code}>{'{workflow}'}</span> its name, <span className={code}>{'{input.name}'}</span> answers to the
              questions it asks when run by hand, <span className={code}>{'{archive}'}</span> the archive “Pack” made, and{' '}
              <span className={code}>{'{output}'}</span> what the last SSH command printed.
            </P>
          </Section>

          <Section id="safety" title="Test runs and safety">
            <div className={card}>
              <h3 className="flex items-center gap-2 text-xs font-bold text-text-primary">
                <FlaskConical size={14} className="text-brand-500" aria-hidden /> Test run first
              </h3>
              <P>
                A test run does everything that only looks (lists folders, finds files, checks what a sync would copy) and skips everything
                that changes something, saying what it <i>would</i> do: “Would delete C:/logs/old.log”. The numbers are real, so you see
                exactly which files a step would touch.
              </P>
            </div>
            <div className={card}>
              <h3 className="flex items-center gap-2 text-xs font-bold text-text-primary">
                <ShieldAlert size={14} className="text-amber-500" aria-hidden /> Production servers
              </h3>
              <P>
                Servers you marked as production are protected. Workflows run on their own, so they can’t ask you first: a workflow may
                only change a production server when “Allowed to change production servers” is on in its settings. Workflows moved from
                your old scheduled jobs and automations have it on, as they could change those servers before.
              </P>
            </div>
            <div className={card}>
              <h3 className="text-xs font-bold text-text-primary">Results and history</h3>
              <P>
                Each run ends as Finished, Finished with problems, Failed or Stopped, with every step’s result and a log. The last 30 runs
                of each workflow are kept. A workflow that ran on its own and had a problem also tells you, with a message and a desktop
                notification.
              </P>
            </div>
            <div className={card}>
              <h3 className="text-xs font-bold text-text-primary">Run by AI agents</h3>
              <P>
                AI agents connected to FilePilot (Settings → AI agents) can list your workflows and run them while FilePilot is open. By
                default you allow each run when the agent asks, seeing the workflow and the agent’s answers to its questions; you can let
                an agent run a workflow without asking, or hide it. Their runs work like yours, test runs included, and are listed with
                the workflow’s other runs. A workflow allowed to change production servers always asks first. The question shows which
                connections the workflow works on; an agent can withdraw a run you have not answered yet, or stop a run it started.
              </P>
            </div>
          </Section>

          <Section id="code" title="Writing code (fp)">
            <P>
              For anything the blocks can’t do, write JavaScript: a whole workflow in code (+ → Write code), or a “Run JavaScript” step
              among blocks. Your code runs in a sandbox and can only use <span className={code}>fp</span>. Most calls are async: put{' '}
              <span className={code}>await</span> in front. A saved connection is named by its name, e.g.{' '}
              <span className={code}>{"await fp.list('Shop server', '/var/www')"}</span>; <span className={code}>null</span> is this computer.
              Any block workflow can be shown as code (⋯ → Show as code) to see how it’s done.
            </P>
            {(['Basics', 'Connections', 'Files', 'Server', 'Messages'] as const).map((group) => (
              <div key={group} className="space-y-2">
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-text-muted">{group}</h3>
                <div className="rounded-2xl border border-border divide-y divide-border bg-surface-3">
                  {FP_API.filter((c) => c.group === group).map((c) => (
                    <div key={c.name} className="p-4 space-y-2">
                      <h4 className="font-mono text-xs font-bold text-text-primary">{signature(c)}</h4>
                      <p className="text-[12px] text-text-secondary leading-relaxed">
                        {c.description} {c.changes && <span className="text-text-muted">(A test run reports it instead.)</span>}
                      </p>
                      {c.params.length > 0 && (
                        <dl className="text-[11px] grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 m-0">
                          {c.params.map((p) => (
                            <div key={p.name} className="contents">
                              <dt className="font-mono text-text-primary">{p.name}</dt>
                              <dd className="text-text-muted m-0">{p.description}</dd>
                            </div>
                          ))}
                        </dl>
                      )}
                      <pre className="m-0 p-2.5 rounded-lg bg-surface-1 border border-border text-[11px] font-mono text-text-primary whitespace-pre-wrap">{c.example}</pre>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            <div className={card}>
              <h3 className="font-mono text-xs font-bold text-text-primary">fp.event</h3>
              <P>
                What started the run: <span className={code}>null</span> when run by hand, else its values (see “Values like {'{date}'}”
                above), e.g. <span className={code}>fp.event.file</span>, <span className={code}>fp.event.server</span>. In a “Run JavaScript”
                step inside For each, <span className={code}>fp.event.item</span> is the file.
              </P>
            </div>
          </Section>

          <Section id="faq" title="Questions">
            {FAQ.map(([q, a]) => (
              <div key={q} className={card}>
                <h3 className="text-xs font-bold text-text-primary">{q}</h3>
                <P>{a}</P>
              </div>
            ))}
          </Section>
        </div>
      </div>
    </div>
  );
}

function TokenTable({ title, rows }: { title: string; rows: { token: string; label: string }[] }) {
  return (
    <div className="space-y-2">
      <h3 className="text-[11px] font-bold uppercase tracking-wider text-text-muted">{title}</h3>
      <div className="rounded-2xl border border-border divide-y divide-border bg-surface-3">
        {rows.map((r) => (
          <div key={r.token} className="flex items-baseline gap-3 px-4 py-2">
            <code className="px-1 py-0.5 rounded bg-surface-2 border border-border font-mono text-[11px] text-text-primary shrink-0 w-48">{r.token}</code>
            <span className="text-[12px] text-text-secondary">{r.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
