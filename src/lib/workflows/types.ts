/**
 * Workflows: **When** (one trigger) → **Do** (steps), built with blocks or
 * written as code. See docs/plans/workflows-and-plugins.md.
 */
import type { AutomationEventType } from '../../stores/automationStore';

/**
 * A place: where (`connection`) and a path, which may contain {tokens}.
 *
 * `connection` is one of:
 * - `'local'`: this computer;
 * - a saved connection's id (opened when needed);
 * - `'trigger'`: the connection of the event that started the run;
 * - `'item'`: the connection of the file a "For each" step is on;
 * - `'active'`: the connection of the tab in front (runs by hand).
 */
export interface Location {
  connection: string;
  path: string;
}

export type Trigger =
  | {
      type: 'manual';
      /** e.g. "Ctrl+Alt+B". */
      shortcut?: string;
      /** Offer it in the file list's right-click menu ("Run on selection"). */
      inFileMenu?: boolean;
      /** Show it as a button in the SSH terminal. */
      inTerminal?: boolean;
    }
  | {
      type: 'schedule';
      /** Standard five-field cron, e.g. "0 2 * * *". */
      cron: string;
      /** Run once at start when a run was missed while FilePilot was closed. */
      runMissed?: boolean;
    }
  | {
      type: 'event';
      event: AutomationEventType;
      /** Only for this saved connection (connection and transfer events). */
      profileId?: string | null;
      /** Only files whose name matches, e.g. "*.csv, *.tsv" (transfer events). */
      filePattern?: string;
      /** Only this scheduled job (job events). */
      jobId?: string | null;
      jobStatus?: 'any' | 'success' | 'problem';
    }
  | {
      type: 'folder';
      /** The folder to watch: on this computer or a saved connection (profile id). */
      folder: Location;
      /** Only files like these, e.g. "*.csv, *.pdf" (default: every file). */
      pattern?: string;
      /** How often a server folder is checked, in minutes (this computer: every 15 s). */
      everyMinutes?: number;
    };

export interface Step {
  id: string;
  /** A catalogue kind ("copy", "for-each", …) or "plugin:<plugin>/<step>". */
  kind: string;
  params: Record<string, unknown>;
  enabled: boolean;
  /** What a failure does: stop the run, or note it and go on. */
  onError: 'stop' | 'continue';
  /** Steps inside "For each" and "If". */
  children?: Step[];
  /** "Otherwise" steps of "If". */
  elseChildren?: Step[];
}

/** Asked when the workflow is run by hand, used as {input.key}. */
export interface WorkflowInput {
  key: string;
  label: string;
  type: 'text' | 'folder';
  default?: string;
}

export interface Workflow {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  trigger: Trigger;
  mode: 'blocks' | 'code';
  steps: Step[];
  /** mode "code": a script with `fp`, as macros were. */
  code?: string;
  inputs?: WorkflowInput[];
  /** It may change servers marked production (it runs unattended, so it can't ask). */
  allowProduction?: boolean;
  /** What it was made from when macros, automations, jobs and SSH macros moved over. */
  migratedFrom?: { kind: 'macro' | 'automation' | 'job' | 'ssh-macro'; id: string };
  createdAt: string;
  updatedAt: string;
}

export type StepStatus = 'ok' | 'problems' | 'failed' | 'skipped' | 'stopped';

export interface StepResult {
  stepId: string;
  kind: string;
  /** The step as a sentence, with the values of this run. */
  title: string;
  status: StepStatus;
  message?: string;
  startedAt: string;
  ms: number;
  /** "For each": what happened to each item (at most 200). */
  items?: { label: string; status: StepStatus; message?: string }[];
  /** How many items there were, when `items` was cut (runs sent to agents). */
  itemCount?: number;
  /** Steps inside "If" that ran. */
  children?: StepResult[];
  /** "Sync folders": its sync, for reviewing conflicts (the id is the same for the same two folders). */
  sync?: { jobId: string; sourceProfile: string | null; destProfile: string | null };
}

export type RunStatus = 'running' | 'success' | 'problems' | 'failed' | 'stopped';

export interface WorkflowRun {
  id: string;
  workflowId: string;
  workflowName: string;
  /** What started it, in words: "By hand", "Every day at 02:00", "An upload finished: a.csv". */
  trigger: string;
  testRun: boolean;
  startedAt: string;
  finishedAt?: string;
  status: RunStatus;
  /** One line: "Finished", "Finished with 2 problems", "Failed: …". */
  message: string;
  steps: StepResult[];
  log: string[];
}
