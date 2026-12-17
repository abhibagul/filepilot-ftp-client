# Workflows and plugins: plan

Status: agreed 2026-12-16. We work through the stages in order. Each stage ends
with the checks under "Done when", a test by you in the real app, and a
local commit.

Decisions:

- The new place is called **Workflows**.
- Macros, automations (Settings), scheduled jobs (Transfers → Scheduler) and
  SSH macros all **become workflows**. Existing ones are converted on first
  start. The old data stays where it is, untouched, so nothing is lost.
- First-party plugins: **Cloudflare cache purge**, **Slack / Teams /
  Discord**, **Image resize/convert**, **WordPress helper**.
- Workflows run while FilePilot is open, as scheduled jobs do today. Runs
  missed while it was closed are shown, with "run now".

## What is wrong today

Macros:

- A script that catches its own error is reported as "Execution finished
  successfully" (seen with a backup that failed).
- Scripts need connection ids (`'replace-with-active-conn-id'`), which nobody
  can know.
- Nothing shows what a script *would* do before it copies or deletes.
- Four overlapping features in four places: macros (sidebar), automations
  (Settings), scheduled jobs (Transfers panel), SSH macros (own editor).
- The guide and the editor's help are written separately from the code and
  drift from it.

Plugins:

- The registry is empty: the store shows nothing.
- A plugin can only add a connection type, a panel and settings. It cannot
  add menu items, toolbar commands, workflow steps or file previews.
- The guide is for developers only; one heading is unreadable (dark green on
  dark), and it points at `plugins/mock-vault`, which users don't have.

## The design

### A workflow

**When** (one trigger) → **Do** (a list of steps). Built with blocks, or
written as code. Stored as data:

```ts
interface Workflow {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  trigger: Trigger;
  mode: 'blocks' | 'code';
  steps: Step[];          // mode 'blocks'
  code?: string;          // mode 'code' (today's macros)
  inputs?: WorkflowInput[]; // asked when run by hand, e.g. "Folder to back up"
  allowProduction?: boolean; // may change servers marked production
  migratedFrom?: { kind: 'macro' | 'automation' | 'job' | 'ssh-macro'; id: string };
}

type Trigger =
  | { type: 'manual'; shortcut?: string; inFileMenu?: boolean; inTerminal?: boolean }
  | { type: 'schedule'; cron: string; runMissed?: boolean }
  | { type: 'event'; event: AutomationEventType; profileId?: string; filePattern?: string; jobStatus?: 'any' | 'success' | 'problem' }
  | { type: 'folder'; location: Location; pattern?: string; onlyNew: true }; // stage 3

interface Step {
  id: string;
  kind: string;            // 'copy', 'sync', 'for-each', 'plugin:cloudflare/purge', …
  params: Record<string, unknown>;
  enabled: boolean;
  onError: 'stop' | 'continue';
  children?: Step[];       // for-each, if
  elseChildren?: Step[];   // if
}

interface Location { connection: 'local' | 'trigger' | string /* profile id */; path: string }
```

Values in fields can use `{tokens}`: trigger fields (`{file}`, `{server}`,
`{remotePath}` …), the loop item (`{item.name}`, `{item.path}`), dates
(`{date}`, `{date:yyyy-MM-dd}`, `{time}`), and inputs (`{input.folder}`).
They are inserted as chips from a picker; typing them works too.

### Running

- **Block workflows run in an interpreter in the app**, one step at a time.
  No user code runs, so it does not need the sandbox. It gives each step a
  result (✓ / ✗ / skipped, a message, counts), supports test runs, progress
  and Stop.
- **Code** (the "Run JavaScript" step, and code workflows) runs in the
  existing sandboxed worker with `fp`, as macros do today.
- **"Show as code"** turns blocks into an equivalent `fp` script (one way,
  for learning or to continue in code).
- **Test run**: every step that changes something reports what it would do
  ("would delete 12 files: …") and changes nothing. "For each" lists the real
  matches, so the numbers are real. Sync uses the engine's preview.
- **Honest results**: a run is "Finished", "Finished with 2 problems" or
  "Failed". Every failed call counts, including ones a script caught.
- **History**: the last 50 runs per workflow, each with its trigger, time,
  duration, per-step results and log.
- **Safety**: a workflow that changes a server marked production must be
  saved with "Allowed to change production servers" (it runs unattended, so
  it can't ask). Deletes are shown in red. Unattended runs never prompt.
- **Schedules**: a timer in the app checks every minute (same cron rules as
  the scheduler, from `lib/schedule.ts`). A run missed while FilePilot was
  closed is listed; with "run missed runs on start" it runs once at start.
- **Sync** steps call the existing Rust sync engine (skip unchanged,
  concurrency, excludes, reports) through a command that takes the job's
  settings directly instead of a saved job.

### Steps (first set)

| Group | Steps |
| --- | --- |
| Files | Copy · Sync folders (only changed) · Move · Rename (pattern) · Delete · New folder · Download from a web address · Write a text file · Zip / Unzip · Encrypt / Decrypt · Set permissions |
| Find | For each file (where, name pattern, older/newer than, size, in subfolders, only ones not seen before) · Keep only the newest N (delete the rest) |
| Logic | If (file exists, previous step failed, value compare) · Wait · Stop · Ask me (manual runs only) · Run another workflow |
| Server | Run commands over SSH · Call a web address (HTTP) |
| Tell me | Desktop notification · Message in FilePilot · Post to Slack / Teams / Discord / webhook · Write to the run log |
| Advanced | Run JavaScript |
| Plugins | Steps added by installed plugins |

Each step is defined once in a **step catalogue**: id, group, icon, title,
one-line description, its fields, how it reads as a sentence ("Copy
**C:\Reports** to **Shop server : /backups**, only changed files"), how it
runs, how it test-runs and its code for "Show as code". The editor, the
picker, the guide's step reference and "Show as code" all come from the
catalogue, so they can't drift apart.

Likewise one **`fp` API spec** (name, parameters, returns, description,
example) feeds the code editor's autocomplete and types, the guide's
reference and the sandbox's list of calls.

`fp` gets what the steps need: `sync`, `exists`, `stat`, `find` (pattern,
age, size), `keepNewest`, `zip`, `unzip`, `http`, `ask`. Every call that takes
a connection accepts a saved connection's **name**, its id, an open
connection id, or `null` / `'local'` for this computer, and connects when
needed.

### Screens

- **Sidebar → Workflows** (replaces Macros): each workflow with its trigger
  in words ("Every day at 02:00", "When an upload finishes"), last result, a
  ▶ button and an on/off switch. "+ New workflow" opens the gallery.
- **Gallery**: recipes, "Start from scratch", "Write code".
- **Editor tab**:
  - Header: name, on/off, Test run, Run, ⋯ (duplicate, export, show as code,
    delete).
  - Left: the **When** card, then the steps, with "+" between steps. Steps
    are dragged to reorder, or moved with Alt+↑/↓. A **block library** can be
    opened beside the list; blocks are dragged onto it or added with Enter.
  - Right: the selected step's settings, written as plain questions with
    pickers (connection, folder, pattern, tokens).
  - Bottom: results of the last run or test run, step by step.
- Manual workflows can show in the file right-click menu ("Run on
  selection"), the command palette and have a shortcut.
- SSH macros become workflows with "Show as a button in the SSH terminal";
  the terminal's snippet buttons list those.
- Settings → Automations and Transfers → Scheduler point to Workflows.
- Everything works by keyboard and is labelled for screen readers.

### Moving existing things over (first start)

| From | Becomes |
| --- | --- |
| Macro (script) | Code workflow, run by hand |
| Automation rule | Event trigger + its action (notify / webhook / run the script's workflow) |
| Scheduled job | Schedule trigger + Sync step with the same options; the job stops being scheduled by the Rust scheduler |
| SSH macro | Run-by-hand workflow with "Run commands over SSH", shown in the terminal |

Old records are kept and marked as moved. A one-time note says what moved.

### Recipes (gallery, each asks only for the blanks)

1. Nightly website backup: download `/var/www` into a dated folder, keep the
   last 7, post to Slack.
2. Deploy my site: upload changed files, run a command over SSH, clear the
   Cloudflare cache.
3. WordPress backup: database dump over SSH, download it with `wp-content`.
4. Deliver to a client: files dropped into a local "Outbox" are uploaded and
   a share link is posted.
5. Partner inbox: new `*.csv` on SFTP are downloaded and moved to
   `/processed`.
6. Clean up logs older than 30 days on a server.
7. Camera import: rename photos by date and upload them.
8. Encrypt sensitive files before upload.
9. Tell Teams when a transfer fails.
10. Mirror a bucket to another cloud.

### Plugins

New extension points, declared in the manifest:

```json
"contributes": {
  "steps":    [{ "id": "purge", "title": "Clear Cloudflare cache", "group": "Server", "fields": [] }],
  "commands": [{ "id": "resize", "title": "Resize images…", "where": ["file-menu", "palette"], "files": "*.jpg,*.png" }],
  "previews": [{ "id": "csv", "extensions": ["csv", "tsv"] }]
}
```

with `FilePilotAPI.registerStep`, `registerCommand` and `registerPreview`.
The existing protocol, panel and setting points stay.

Permissions, explained in plain words at install and on the plugin's page:

| Permission | Means |
| --- | --- |
| `network` (exists) | Connect to the internet |
| `files:read` | Read the files you run it on |
| `files:write` | Save new files next to them |
| `ssh` | Run commands on the server you run it on (asks the first time per server) |

A plugin only gets the files and the server of the command or step it is
running for, never your saved connections or passwords.

The store: categories, search, a page per plugin (what it adds, permissions,
version, author, verified badge, readme), install / update / remove,
settings. Developers: "Load a plugin from a folder" with reload, a log view,
"New plugin…" that creates a working starter folder, and a
`filepilot-plugin.d.ts` file for editor help.

First-party plugins, in the `filepilot-plugins` repo (published to GitHub,
registry entries with sha256, marked verified):

- **Cloudflare**: "Clear Cloudflare cache" step and menu item (all, or the
  URLs of the selected files via the connection's web address).
- **Chat notify**: Slack, Teams and Discord steps with proper formatting
  (title, fields, colour by result, link).
- **Image tools**: resize / convert / compress images (menu item and step),
  `files:read` + `files:write`, using OffscreenCanvas in the plugin worker.
- **WordPress helper**: database backup, maintenance mode on/off, cache
  flush (WP-CLI over SSH), as steps and menu items, `ssh`.

### Guides

- **Workflows guide** (replaces the macro guide): what you can automate
  (recipes first), your first workflow in three minutes, triggers, the steps
  (generated from the catalogue), values and tokens, test runs and history,
  safety, and for coders the `fp` reference (generated from the spec) and
  `fp.event` per trigger.
- **Using plugins**: what they add, installing, permissions, removing.
- **Building plugins**: starter folder, manifest and `contributes`, the API
  (generated from the same definitions as the `.d.ts`), the four first-party
  plugins as worked examples, debugging, publishing.
- The editors link to the matching section; each block has a "?".

## Progress

- [x] Stage 1, foundations (commit 60d18c4).
- [x] Stage 2, workflow engine. Not switched on yet: moving the old things
  over and starting schedules and event triggers (`startWorkflows`) happen
  with stage 3, so nothing changes until the Workflows screens exist.
- [x] Stage 3, builder. Switched on: at the first start, macros, automations,
  scheduled jobs and your own SSH macros become workflows (kept: the old
  records; paused: the old jobs; stopped: old automation rules). Moved items
  keep "allowed to change production servers", as they could before.
  Not done yet: the "files appear in a folder" trigger (a schedule with
  "For each … only new ones" covers it for now), and reviewing sync conflicts
  of workflow syncs (the Scheduler tab only shows the old jobs' conflicts).
- [x] Stage 4, recipes and guide. Ten recipes (the list above; "share link"
  in client delivery left out: it needs a pre-signed URL step). Each one is
  test-run in the unit tests against a fake file system; not yet against a
  real SFTP server. Test runs now remember what earlier steps would have made
  (a later step deleting or listing it works as it would for real).
- [x] Stage 5, plugin platform. Steps, commands (file menu, palette) and
  previews; permissions network, files:read, files:write, ssh (SSH asks once
  per server; production servers ask first); every file and SSH call checked
  against what the run was given; install-from-folder shows what a plugin
  adds and may do first; unknown permissions are refused (Rust); developing
  from a folder with reload on save, "New plugin…" starter, per-plugin log;
  both guides rewritten. Toolbar commands are not done (menu and palette
  cover them).
- [x] Stage 6, store and first-party plugins (app 0.4.0). Web requests from
  workflows and plugins go through FilePilot (`web_request` in Rust), so
  Slack, Teams, Discord and Cloudflare work despite the window's CORS rules;
  plugins only reach public internet addresses (no redirects, private and
  local addresses refused after DNS). Store page: filters (updates, installed,
  reviewed, tags), what each plugin adds, permission chips, "needs FilePilot
  x.y", update all. Four plugins in the filepilot-plugins repository
  (Cloudflare cache purge, Slack/Teams/Discord, image tools, WordPress
  helper) with tests, a repeatable zip build and catalogue entries; they
  need FilePilot 0.4.0. Not tested against the real services yet.

## Stages

### 1. Foundations

- Honest run results (failed calls counted, "finished with problems").
- Connections by name everywhere in `fp`, with clear errors ("No saved
  connection named …; your connections are: …").
- The `fp` API spec as one source for autocomplete, types and the sandbox.
- Test-run mode in the sandbox for code (`fp` calls that change things log
  "would …").
- Fix the plugin guide's unreadable heading and the mock-vault text.

Done when: unit tests for results, name lookup and test runs; the screenshot
case ends with "Finished with 1 problem"; tsc, vitest, cargo clean.

### 2. Workflow engine

- Workflow types, storage (durable storage, like macros), step catalogue
  with the first set of steps, interpreter with test runs, tokens, history.
- `fp` additions and the Rust commands they need (sync with settings,
  zip/unzip, stat/exists, HTTP).
- Schedule timer, event triggers (from the automation bus), manual runs.
- Migration of macros, automations, jobs and SSH macros, reversible.

Done when: vitest covers the interpreter (each step, errors, test runs,
for-each, if), tokens, schedules and migration with realistic old data;
cargo tests for the new commands; existing automations keep firing.

### 3. Workflow builder

- Sidebar list, gallery, editor tab (steps, library with drag and drop,
  settings panel, results), history, "Show as code", code mode (today's
  editor, improved), run from file menu / palette / shortcut, terminal
  buttons, folder trigger.
- Settings → Automations and Transfers → Scheduler point to Workflows.

Done when: a non-coder can build the backup recipe without typing paths or
code; everything by keyboard; axe clean in both themes; screenshots
reviewed.

### 4. Recipes and the Workflows guide

Done when: every recipe works in a test run against the mock and a real
SFTP server, and the guide's references are generated.

### 5. Plugin platform

- `contributes` steps / commands / previews, permissions and their host
  APIs, install-time permission screen, dev mode (load folder, reload, log),
  "New plugin…", `.d.ts`, both plugin guides.

Done when: a sample plugin adds a step, a menu item and a preview; it gets
only the files it was run on; permission denials are tested.

### 6. Store and first-party plugins

- Store pages, updates, the four plugins, registry published.

Done when: the four install from the registry in a release build and work
in workflows and menus.

## Checks for every stage

- `npx tsc`, `npx vitest run`, `cargo test` for the touched crates.
- Browser build screenshots in dark and light, axe audit.
- You try it in `npm run tauri dev`; then a local commit (no push).
