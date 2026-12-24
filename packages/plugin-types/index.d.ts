// FilePilot plugin API: the FilePilotAPI object your index.js is given.
// Guide: FilePilot → Plugins (sidebar) → ⋯ → Plugin guide.
// In an editor: keep this file next to index.js, or install
// filepilot-plugin-types and list it in jsconfig.json "types".

/** A file or folder a command was given. */
interface PluginFile {
  name: string;
  path: string;
  isDir: boolean;
  size?: number;
  /** Its web address, from its connection's website (connection settings → Website); null when it has none or the file is outside it. */
  url?: string | null;
}

/** A place chosen in a step's "location" field. */
interface PluginPlace {
  path: string;
  /** The saved connection's name, or null for this computer. */
  server: string | null;
}

/** What a step or command may use while it runs. Every call is checked. */
interface PluginContext {
  /** Write a line to the run log (workflows) or the plugin's log. */
  log(message: string): Promise<void>;
  /** Read a file you were given (needs "files:read"). { pane: 'other' }: a file in the other pane's folder (commands with "otherPane"). */
  readFile(path: string, options?: PaneOption): Promise<Uint8Array>;
  readText(path: string, options?: PaneOption): Promise<string>;
  /** What is in a folder you were given (needs "files:read"): its files and folders, not deeper. */
  list(path: string, options?: PaneOption): Promise<Array<{ name: string; path: string; isDir: boolean; size: number }>>;
  /** Save a file next to the files you were given (needs "files:write"). */
  writeFile(path: string, data: Uint8Array | string, options?: PaneOption): Promise<void>;
  /**
   * A file you were given as a file on this computer, for a program to open
   * (needs "files:read"): a server's file is downloaded to a temporary
   * folder (kept until FilePilot closes; up to 200 MB); a file on this
   * computer is its own path.
   */
  localCopy(path: string, options?: PaneOption): Promise<string>;
  /**
   * The first of these that is on this computer (needs "programs"): names
   * are looked for on PATH ("putty", "code"), paths may use %VAR%, $VAR and
   * ~ ("%ProgramFiles%\\PuTTY\\putty.exe", "/Applications/iTerm.app").
   */
  findProgram(candidates: string | string[]): Promise<{ path: string; name: string } | null>;
  /**
   * Start a program on this computer (needs "programs"). FilePilot asks the
   * person the first time this plugin opens it, never through a shell.
   * Arguments are text, or files FilePilot makes (deleted after
   * `keepFiles` seconds, default 60):
   * - { password: true }: the connection's password in a file (e.g. PuTTY's -pwfile);
   * - { key: 'ppk' | 'openssh' }: its private key as that kind of file (the
   *   key file itself when it already is, else a copy without passphrase);
   * - { file: 'text', name?: 'cd.sh', executable?: true }: a file with this text;
   *   {{keyFile}} in it becomes the path of the key, e.g. in a script a terminal runs.
   * With wait: true it gets no window, and resolves to its exit code and
   * output once it ends (timeout: seconds, default 60, at most 600).
   */
  launch(program: string, args?: LaunchArg[], options?: LaunchOptions): Promise<LaunchResult | null>;
  /** "windows", "mac" or "linux". */
  platform: 'windows' | 'mac' | 'linux';
  /**
   * Run git (needs "git") in the folder: by default the run's folder (a
   * repository's top) or the folder of what it was given; `cwd` another
   * folder inside them. On a server it runs over SSH. Reading (log, show,
   * diff, status, blame, branch…) runs at once; changing (pull, fetch,
   * commit, checkout, push, add, merge, stash) is shown to the person, who
   * confirms each time. Options that point git at other files or programs
   * are refused. Resolves even when git fails: look at `code`.
   */
  git(args: string[], options?: { cwd?: string; pane?: 'this' | 'other' }): Promise<{ code: number; stdout: string; stderr: string; kind: 'read' | 'change' }>;
  /** Show two texts side by side in FilePilot's compare view (e.g. a file before and after a commit). */
  showDiff(diff: { title?: string; fileName?: string; left: { title: string; text: string }; right: { title: string; text: string } }): Promise<void>;
  /**
   * Open one of your panels (manifest "panels") in a tab, for this folder
   * (or `folder`, a repository's top above what you were given), with a
   * state of yours its render(ctx) gets as ctx.state. The same panel,
   * folder and state: the tab that is open already.
   */
  openTab(panelId: string, options?: { title?: string; state?: unknown; folder?: string; server?: boolean }): Promise<void>;
  /** Run a shell command on the server you were given (needs "ssh"; the user allows it once per server). */
  ssh(command: string): Promise<string>;
  /**
   * Open FilePilot's SSH terminal on that server in a new tab, and type this
   * command once the shell is ready (needs "ssh"), e.g.
   * `docker exec -it web sh`. One line; only while the person is there.
   */
  terminal(command: string, options?: { title?: string }): Promise<void>;
  /** Show this folder of that server in the file pane (needs "ssh"; only while the person is there), e.g. a container's data. */
  openFolder(path: string): Promise<void>;
  /**
   * Open your connection type (manifest "protocol", registered with
   * `open`) in a file tab, through the server this panel is for (needs
   * "ssh"; FilePilot 0.9.1+), e.g. a container's files. Your `open(config,
   * conn)` gets `options` in config.options, and conn.ssh runs on that
   * server. The same options open already: that tab comes to the front.
   */
  openConnection(options: { title?: string; options?: Record<string, string>; path?: string }): Promise<void>;
  /**
   * Open a database (needs "database"), as FilePilotAPI.db.open. A SQLite
   * file this command was given may be opened without being chosen first.
   */
  openDatabase(spec: DatabaseSpec): Promise<DatabaseInfo>;
  /**
   * Back up a database you opened (FilePilotAPI.db.open) into `to`, a file
   * (.sql or .sql.gz) in a folder on this computer you were given, without
   * asking (needs "files:write"), e.g. a workflow step's folder.
   */
  dumpDatabase(handle: string, options: { to: string; tables?: string[]; data?: boolean }): Promise<{ path: string; tables: number; rows: number; views: number; notes: string[] }>;
  /** The rows of `sql` into `to` (.csv, .json, .sql; .gz gzips), in a folder on this computer you were given (needs "files:write"). */
  exportRows(handle: string, options: { to: string; sql: string; params?: DatabaseValue[]; format?: 'csv' | 'json' | 'sql'; table?: string }): Promise<{ path: string; rows: number }>;
  /**
   * Workflow steps only (the workflow is the consent; nothing is asked): run
   * the .sql or .sql.gz file `from` (on this computer, given to the step, e.g.
   * by an earlier step) into a database you opened (needs "files:read"). The
   * database is backed up into FilePilot's backups first (named `backupName`,
   * as db.snapshots lists them); a production one only when the workflow may
   * change production servers.
   */
  importDatabase(handle: string, options: { from: string; keepGoing?: boolean; backupName?: string }): Promise<{ statements: number; failed: number; errors: Array<{ line: number; message: string; statement: string }>; backup: DatabaseSnapshot }>;
  /** Workflow steps only: copy a database (or some tables) into another of the same kind, `to` backed up first, as importDatabase. */
  copyDatabase(from: string, to: string, options?: { tables?: string[]; data?: boolean; backupName?: string }): Promise<{ statements: number; failed: number; backup: DatabaseSnapshot }>;
  /**
   * Say how far it got: a card with a bar and Stop for commands, a line in
   * the run log for steps. Resolves to false once the person pressed Stop:
   * finish what you are doing and return (later file and SSH calls fail).
   */
  progress(done: number, total: number, text?: string): Promise<boolean>;
}

interface PaneOption {
  /** "other": the other pane's folder (commands with "otherPane"). */
  pane?: 'this' | 'other';
}

type LaunchArg =
  | string
  | { password: true }
  | { key: 'ppk' | 'openssh' }
  /** A file with this text; {{keyFile}} in it becomes the path of the connection's key (as `key`, default 'openssh'). */
  | { file: string; name?: string; executable?: boolean; key?: 'ppk' | 'openssh' };

interface LaunchOptions {
  /** Wait until it ends; resolves to its exit code and output (it gets no window). */
  wait?: boolean;
  /** With wait: give up after this many seconds (default 60, at most 600). */
  timeout?: number;
  /** A folder on this computer it was given, to start in. */
  cwd?: string;
  /** Keep the files made for it this many seconds (default 60). */
  keepFiles?: number;
}

interface LaunchResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** A route (FilePilotAPI.setRoute). */
interface RouteSpec {
  /** Shown on the connections that use it, e.g. "Tor". */
  label?: string;
  /** "socks5" (default) or "http". */
  type?: 'socks5' | 'http';
  host: string;
  port: number;
  username?: string;
  password?: string;
  /** Every connection. */
  all?: boolean;
  /** Saved connections by id (FilePilotAPI.connections()). */
  connections?: string[];
}

/** What a plugin with "programs" learns of the connection a command runs on (never its password or key). */
interface ConnectionDetails {
  /** e.g. "sftp", "ftp", "s3". */
  protocol: string;
  host: string;
  port: number | null;
  user: string | null;
  /** How FilePilot signs in: a private key, else a password. */
  auth: 'key' | 'password' | 'none';
  /** The key's kind ("ppk": PuTTY's), when it signs in with one. */
  keyFormat: 'ppk' | 'openssh' | null;
  /** FilePilot can hand the password to a program ({ password: true }). */
  hasPassword: boolean;
  /** The SSH host key FilePilot trusts, e.g. { algorithm: 'ssh-ed25519', fingerprint: 'SHA256:…' }. */
  hostKey: { algorithm: string; fingerprint: string } | null;
  /** A jump host (bastion) it goes through. */
  jump: { host: string; port: number; user: string | null } | null;
  /** The folder it opens in, when one is set. */
  folder: string | null;
}

/** A field of a question asked with ctx.ask. */
interface AskField {
  key: string;
  label: string;
  /** "range": a slider (min, max, step). */
  type?: 'text' | 'textarea' | 'number' | 'select' | 'toggle' | 'range';
  default?: string | number | boolean;
  /** For "select"; `hint` is a second line, e.g. "1600 px". */
  options?: Array<{ value: string; label: string; hint?: string } | string>;
  /** For "select": a list (default), tiles with their hints ("cards") or a row of buttons ("buttons"). */
  style?: 'list' | 'cards' | 'buttons';
  help?: string;
  placeholder?: string;
  /** For "number" and "range". */
  min?: number;
  max?: number;
  /** For "range" (default 1). */
  step?: number;
  /** After a number, e.g. "px". */
  unit?: string;
  required?: boolean;
  /** Half the width, beside another half one (e.g. width and height). */
  half?: boolean;
  /** Shown only while another field has one of these values, e.g. { key: 'size', is: ['custom'] }. */
  showIf?: { key: string; is: Array<string | number | boolean> };
  /** Under "More options", closed at first: for what is rarely changed. */
  more?: boolean;
}

interface AskForm {
  title: string;
  /** A sentence or two above the fields. */
  message?: string;
  /** Short facts under the title, e.g. ['photo.jpg', '4032 × 3024 px', '3.1 MB']. */
  facts?: string[];
  /** The button's words, e.g. "Resize". Default "Continue". */
  submit?: string;
  fields: AskField[];
  /** Start with what was chosen last time (a name of your choice, e.g. "resize"). */
  remember?: string;
}

interface StepContext extends PluginContext {
  /** A test run: say what you would do, change nothing (only steps with "changes": false are called in test runs). */
  testRun: boolean;
  /**
   * The workflow may change servers and databases marked as production (its setting). FilePilot checks
   * this itself for files, commands and imports; check it before changing a production database yourself
   * (e.g. with db.query). Undefined in FilePilot before 0.9.1.
   */
  mayChangeProduction?: boolean;
  /**
   * What earlier steps of this run changed on servers (copied, synced,
   * written, deleted, renamed), with their web addresses; needs "uploads"
   * (else empty). E.g. clear a CDN's cache of just the files a Sync copied.
   */
  changed: ChangedFile[];
}

/** A change on a server (onChange, ctx.changed in steps). */
interface ChangedFile extends UploadedFile {
  change: 'upload' | 'delete' | 'rename' | 'restore';
  /** A rename's old path and old web address. */
  from?: string;
  fromUrl?: string | null;
}

/** A file or folder just uploaded (onUpload). */
interface UploadedFile {
  name: string;
  path: string;
  isDir: boolean;
  /** Its web address, from its connection's website; null when it has none. */
  url: string | null;
  /** production: the connection is marked as a production server. */
  connection: { id: string | null; name: string; website: PluginWebsite | null; production: boolean };
}

/** A connection's website: its address and the server folder it is served from. */
interface PluginWebsite {
  url: string;
  root: string;
}

interface CommandContext extends PluginContext {
  /** The files the user chose. */
  files: PluginFile[];
  /** The server they are on (its name), or null for this computer. */
  server: string | null;
  /**
   * That connection: its saved profile's id (stable, unlike the name), name
   * and website; null for this computer. `details` (address, user, how it
   * signs in): plugins with "programs" only.
   */
  connection: { id: string | null; name: string; website: PluginWebsite | null; production: boolean; details?: ConnectionDetails | null } | null;
  /**
   * The other pane, for commands with "otherPane": the folder open there and
   * its server (null: this computer). Read it with { pane: 'other' }.
   */
  otherPane: { path: string; server: string | null; connection: { id: string | null; name: string; website: PluginWebsite | null; production: boolean } | null } | null;
  /**
   * FilePilot asks the person for the website of this connection, with your
   * suggestion filled in, and saves it in the connection's settings. Resolves
   * to the website, or null when they cancel.
   */
  askWebsite(suggestion?: { url?: string; root?: string }): Promise<PluginWebsite | null>;
  /**
   * Ask before going on, in a FilePilot dialog: numbers come back as
   * numbers, toggles as true or false. Resolves to null when the person
   * cancels (return without a result: FilePilot then says nothing).
   */
  ask(form: AskForm): Promise<Record<string, string | number | boolean> | null>;
}

interface PreviewFile {
  name: string;
  path: string;
  size: number;
  bytes: Uint8Array;
  /** The bytes as UTF-8 text. */
  text(): string;
}

/**
 * A step's values, by field key: text with {values} filled in, numbers,
 * toggles as booleans, "location" fields as a PluginPlace, "connection"
 * fields as the connection's name (null: this computer).
 */
type StepParams = Record<string, any>;

type ResultStatus = 'ok' | 'warn' | 'error';

/**
 * What a step or command reports: a message, or nothing. A command that
 * returns a title, figures, details or a link gets a result window; a
 * message alone is a short notice. In workflows the figures and details go
 * to the run's log, and status "error" fails the step.
 */
type Outcome =
  | string
  | void
  | {
      message?: string;
      title?: string;
      status?: ResultStatus;
      /** Up to 8, e.g. { label: 'Smaller by', value: '75%' }. */
      stats?: Array<{ label: string; value: string | number }>;
      /** One line each, e.g. a file that failed, with status "error". */
      details?: Array<string | { text: string; status?: ResultStatus }>;
      /** A button that opens an https address. */
      link?: { label: string; url: string };
      /** A workflow step's values for later steps, as {key}: only the keys its manifest "outputs" list. */
      values?: Record<string, string | number | boolean>;
    };

interface HttpResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  body: string;
}

interface PanelOptions {
  title: string;
  /** Its button in the activity bar: a lucide icon name, e.g. "Cloud" (the plugin guide lists those FilePilot has). */
  icon?: string;
  /**
   * The panel's HTML (no scripts), in FilePilot's look and theme. Plain
   * headings, buttons, inputs and tables already match; the guide lists the
   * fp- classes (cards, badges, notices, figures, lists, empty states) and
   * icons (<i data-icon="Cloud"></i>). Buttons with data-action="…" call
   * onAction; data-confirm="Clear everything?" asks first; a text box with
   * data-submit="run" runs that action on Enter (Ctrl+Enter in a text area).
   * <div class="fp-fill"> as the first element fills the tab edge to edge.
   * Return { html, grids } for spreadsheets: see PanelGrid.
   */
  render(ctx?: FolderContext): Promise<string | PanelDrawing> | string | PanelDrawing;
  /**
   * A button was clicked; `values` has the panel's inputs by name. Return
   * false to keep the panel as it is (it is drawn again otherwise). `ctx`:
   * for a panel that follows a folder view (manifest panel "folderView"),
   * or one opened in a tab with ctx.openTab.
   */
  onAction?(action: string, values: Record<string, string | boolean>, ctx?: FolderContext): unknown;
}

/**
 * What a folder view, a panel following one, or a tab opened with
 * ctx.openTab gets: the folder, and what it may do there.
 */
interface FolderContext extends PluginContext {
  /** The folder: `root` holds the name the view looks for (a repository's top), `path` is the one open in the pane. null: none (a panel while no such folder is open). */
  folder: {
    root: string;
    path: string;
    pane: 'local' | 'remote';
    /** The server's name, or null for this computer. */
    server: string | null;
    connection: { id: string | null; name: string; production: boolean } | null;
  } | null;
  /** A tab's state, as given to ctx.openTab (e.g. the commit it shows); null otherwise. */
  state: any;
  /**
   * The server a panel follows (manifest panel "server") or a tab was opened
   * for (openTab with server: true): ctx.ssh and ctx.terminal run there.
   * null when no SSH server is open.
   */
  connection: { id: string | null; name: string; production: boolean } | null;
}

/** A panel with spreadsheets: its HTML has <fp-grid data-grid="rows"></fp-grid> where each goes. */
interface PanelDrawing {
  html: string;
  grids?: Record<string, PanelGrid>;
  /**
   * The code editors of its <fp-code name="sql" data-language="sql"> elements,
   * by name: words to offer as people type (e.g. table and column names). The
   * text arrives in onAction as values[name], what is selected as
   * values[`${name}_selection`]; Ctrl+Enter runs the element's data-submit.
   */
  code?: Record<string, { language?: string; completions?: string[] }>;
}

/**
 * A spreadsheet FilePilot draws and runs in a panel: select, drag a range,
 * type or double-click to edit (Enter, Tab, Esc), drag the corner square to
 * fill down, copy and paste (also with Excel), Ctrl+Z, a right-click menu,
 * column widths, the whole value of a cell. Changes wait until Save; then
 * onAction gets them:
 * - "grid-save": values.grid, values.changes = JSON of { updates: [{ row,
 *   values: { [column]: value } }], inserts: [{ values: { [column]: value } }],
 *   deletes: [row] }, rows by their index in `rows`. Draw it again with a new
 *   `version` once saved (what still waits is kept while the version stays).
 * - "grid-preview" (Show SQL): the same changes; draw it again with `preview`.
 * - "grid-sort": values.column (index), values.name, values.dir ("asc" | "desc").
 * - "grid-filter" (Show only rows like this): values.column, values.name, values.value, values.isNull.
 * - "grid-page" (with `pager`): values.dir ("prev" | "next"); "grid-size": values.size.
 * - "grid-ref" (the ↗ of a column with `ref`): values.column, values.name, values.value.
 * People zoom the grid in and out themselves (Ctrl + wheel, Ctrl +/−, the status line), as in a spreadsheet program.
 */
interface PanelGrid {
  columns: Array<{
    name: string;
    /** The database type: dates, times, yes/no (tinyint(1), boolean) and JSON get their own editors. */
    type?: string;
    key?: boolean;
    align?: 'left' | 'right';
    mono?: boolean;
    width?: number;
    readOnly?: boolean;
    /** NULL may be chosen. */
    nullable?: boolean;
    /** Edited as a list (an ENUM, the rows of a small table it points to). */
    options?: Array<{ value: string; label: string }>;
    /** The table it points to: a ↗ link on each value (action "grid-ref"). */
    ref?: string;
  }>;
  rows: DatabaseValue[][];
  version: string;
  editable?: boolean;
  /** Rows may be added (Add a row, Duplicate row). */
  insert?: boolean;
  delete?: boolean;
  sort?: { column: number; dir: 'asc' | 'desc' } | null;
  /** The number of the first row, e.g. 101 on the second page of 100. */
  firstRow?: number;
  /** Shown when there are no rows. */
  empty?: string;
  /** What the changes waiting will do (after "grid-preview"). */
  preview?: string | null;
  /** Asked before saving, e.g. on a production server. */
  confirmSave?: string | null;
  /** Asked before saving when rows are deleted, e.g. other tables' rows are deleted with them (FilePilot 0.9.1+). */
  confirmDelete?: string | null;
  /** Offer "Show only rows like this" (action "grid-filter"). */
  filterable?: boolean;
  /** The status line when nothing is selected, e.g. "~806 rows". */
  status?: string;
  /** Pages, in the status line: e.g. { text: 'Rows 1–100 of ~806', prev: false, next: true, size: 100, sizes: [50, 100, 500] }. */
  pager?: { text: string; prev: boolean; next: boolean; size: number; sizes?: number[] } | null;
}

/** What to open (FilePilotAPI.db.open). */
interface DatabaseSpec {
  engine: 'mysql' | 'mariadb' | 'postgres' | 'sqlite';
  /** The database server, as this computer sees it, or (with via) as the SSH server sees it: often 127.0.0.1. */
  host?: string;
  /** Default 3306 (MySQL / MariaDB) or 5432 (PostgreSQL). */
  port?: number;
  user?: string;
  password?: string;
  /** Instead of password: the name of a secret of yours (saveSecret), read by FilePilot, not by you. */
  secret?: string;
  /** The database (schema) to use; MySQL may open without one. */
  database?: string;
  /** Encryption: "prefer" (default), "off", "require", "verify" (the certificate too). */
  tls?: 'off' | 'prefer' | 'require' | 'verify';
  /**
   * A saved SSH connection's id (db.servers()) to reach the database through
   * (port forwarding): the database need not be reachable from here. The
   * person allows each connection once.
   */
  via?: string;
  /** SQLite: the file (one the person chose: db.pickFile(), db.files()). */
  file?: string;
  /** SQLite: the saved connection the file is on (null: this computer). FilePilot works on a copy; saveBack() puts it back. */
  connection?: string | null;
  readOnly?: boolean;
}

interface DatabaseInfo {
  /** Give it to query(), close() and the others. */
  handle: string;
  engine: 'mysql' | 'postgres' | 'sqlite';
  /** "MySQL 8.0.36", "MariaDB 10.11.6", "PostgreSQL 16.2", "SQLite 3.45.0". */
  server: string;
  version: string;
  database: string | null;
  /** Reached through an SSH connection. */
  tunnel: boolean;
  /** Its server is marked as production: ask before changing data. */
  production: boolean;
  /** In words, e.g. "shop on Live server". */
  name: string;
}

/**
 * A value in a result: numbers JSON holds exactly as numbers (others, and
 * DECIMAL, as text), dates and times as the database writes them, binary
 * data as { $bytes: base64, size }, text over 256 KB cut as { $text, size }.
 */
type DatabaseValue = null | boolean | number | string | { $bytes: string; size: number } | { $text: string; size: number };

/** One statement's result. */
interface DatabaseResult {
  columns: Array<{ name: string; type: string }>;
  rows: DatabaseValue[][];
  /** Rows the statement gave, also those past maxRows (counted up to 20 × maxRows). */
  rowCount: number;
  truncated: boolean;
  rowsAffected: number;
  lastInsertId: number | null;
}

interface DatabaseSnapshot {
  file: string;
  path: string;
  size: number;
  /** Seconds since 1970. */
  made: number;
  label: string;
}

interface DatabaseAPI {
  /** Saved SSH connections a database can be reached through (names, never addresses). */
  servers(): Promise<Array<{ id: string; name: string; production: boolean }>>;
  /** SQLite files the person chose for this plugin, newest first. */
  files(): Promise<Array<{ connection: string | null; path: string }>>;
  forgetFile(file: { connection: string | null; path: string }): Promise<void>;
  /** Let the person choose a SQLite file on this computer: it is yours to open from now on (null: cancelled). */
  pickFile(): Promise<{ connection: null; path: string } | null>;
  open(spec: DatabaseSpec): Promise<DatabaseInfo>;
  /**
   * Run SQL: one or more statements, a result each. Each ? outside strings,
   * names and comments is filled with the next of `params` as a literal
   * (strings can never break out). Without params the text runs as it is.
   * maxRows: rows returned per result (default 1000, at most 50 000).
   */
  query(handle: string, sql: string, params?: DatabaseValue[] | null, options?: { maxRows?: number }): Promise<DatabaseResult[]>;
  /** Stop what it is doing (a query, an export…); true when the server took it. */
  cancel(handle: string): Promise<boolean>;
  close(handle: string): Promise<void>;
  /**
   * The rows of `sql` to a file the person picks (csv, json, or sql INSERTs
   * into `table`; a name ending .gz is gzipped), with a progress card and
   * Stop. null when they cancelled.
   */
  export(handle: string, options: { sql: string; params?: DatabaseValue[]; format?: 'csv' | 'json' | 'sql'; table?: string; name?: string }): Promise<{ path: string; rows: number } | null>;
  /**
   * The whole database (or some tables) as SQL to a file the person picks:
   * structure, data (data: false for none), views, MySQL triggers. `notes`
   * say what is not in it (e.g. stored procedures).
   */
  dump(handle: string, options?: { tables?: string[]; data?: boolean; name?: string }): Promise<{ path: string; tables: number; rows: number; views: number; notes: string[] } | null>;
  /**
   * Run a .sql or .sql.gz file the person picks (MySQL DELIMITER, pg_dump's
   * COPY too); FilePilot asks them first. keepGoing: go on past failing
   * statements (they are listed). null when they cancelled.
   */
  import(handle: string, options?: { keepGoing?: boolean }): Promise<{ path: string; statements: number; failed: number; errors: Array<{ line: number; message: string; statement: string }> } | null>;
  /** A SQLite file from a server: put the changed copy back on the server. */
  saveBack(handle: string): Promise<string>;
  /**
   * The sites' database settings files on a saved SSH server (servers()):
   * wp-config.php, .env and configuration.php in the login's home, up to 40,
   * each up to 64 KB, e.g. to offer every site's database. The person allows
   * the server once, as for open({ via }).
   */
  findConfigs(server: string): Promise<Array<{ path: string; text: string }>>;
  /**
   * Back the database up into FilePilot's own folder without asking, e.g.
   * before an import or a big change; the newest 20 of each `name` are kept.
   */
  snapshot(handle: string, options: { name: string; label?: string; tables?: string[] }): Promise<DatabaseSnapshot>;
  /** The backups snapshot() made of `name`, newest first. */
  snapshots(name: string): Promise<DatabaseSnapshot[]>;
  /** Run one of them back into the database; FilePilot asks first (null: declined). */
  restore(handle: string, options: { name: string; file: string }): Promise<{ statements: number; failed: number } | null>;
  /** Copy a database (or some tables) into another open database of the same kind; FilePilot asks first. */
  copy(from: string, to: string, options?: { tables?: string[]; data?: boolean }): Promise<{ statements: number; failed: number } | null>;
  /** A CSV (or tab or semicolon separated) file the person picks: { name, columns, rows }, null when they cancel. */
  readTable(): Promise<{ name: string; columns: string[]; rows: string[][] } | null>;
}

/** A bar above the file list (FilePilotAPI.registerFolderView). */
interface FolderViewOptions {
  /** One compact row of HTML, like a panel's (buttons with data-action, icons, badges). */
  render(ctx: FolderContext): Promise<string> | string;
  onAction?(action: string, values: Record<string, string | boolean>, ctx: FolderContext): unknown;
}

interface SettingOptions {
  label: string;
  /** "password" values are kept in the system keychain, encrypted with the master password when there is one. */
  /** "program": a program's path with a Browse button (e.g. for when findProgram finds none). */
  type?: 'text' | 'password' | 'number' | 'boolean' | 'select' | 'textarea' | 'program';
  default?: unknown;
  /** A sentence under the field. */
  help?: string;
  placeholder?: string;
  /** A link after the hint, e.g. { label: 'Create a token', url: 'https://…' } (https only). */
  link?: { label: string; url: string };
  /** Needed: the plugin shows "Finish setting up" until it is filled in. */
  required?: boolean;
  /** A heading; fields of one group stay together. */
  group?: string;
  /** For "select": the choices, or a function that gives them when the settings open (e.g. read from an API). */
  options?: Array<{ value: string; label: string } | string> | (() => Promise<Array<{ value: string; label: string } | string>>);
}

// ── Connection types (manifest "protocol") ──────────────────────────────

/** A file or folder as a connection type lists it. */
interface RemoteEntry {
  name: string;
  /** The full path. */
  path: string;
  entry_type: 'file' | 'directory' | 'symlink' | 'other';
  size?: number | null;
  /** RFC 3339, e.g. new Date().toISOString(). */
  modified?: string | null;
  /** e.g. "rw-r--r--" */
  permissions?: string | null;
  owner?: string | null;
}

/** What the connection can do; FilePilot hides what it cannot. */
interface ProtocolCapabilities {
  can_resume?: boolean;
  can_rename?: boolean;
  can_chmod?: boolean;
  can_symlink?: boolean;
  can_set_modified?: boolean;
  can_server_side_copy?: boolean;
}

/** The saved connection being opened. */
interface ConnectConfig {
  host: string;
  port: number | null;
  username: string | null;
  credential_id: string | null;
  options: Record<string, string>;
}

/** An upload in progress. */
interface WriteSession {
  writeChunk(data: Uint8Array): Promise<void> | void;
  writeEnd?(): Promise<void> | void;
}

/** What a connection opened with ProtocolHandler.open may use (FilePilot 0.9.1+). */
interface ConnectionContext {
  /** Run a shell command on the server the connection goes through (needs "ssh"); rejects when it fails. Output is text: send files as base64. */
  ssh(command: string): Promise<string>;
}

/** A note above the files of a connection, with up to 4 buttons (onAction). */
interface ConnectionBanner {
  text: string;
  tone?: 'info' | 'warn';
  actions?: { id: string; label: string; confirm?: string }[];
}

/** One open connection (ProtocolHandler.open): its own state, so several can be open at once. */
interface OpenConnection extends Omit<ProtocolHandler, 'connect' | 'disconnect' | 'open'> {
  capabilities?: ProtocolCapabilities;
  banner?: ConnectionBanner;
  /** A button of the banner; FilePilot lists the folder again after it. Return a sentence to show it, or { banner } to change the note. */
  onAction?(id: string): Promise<Outcome | { message?: string; banner?: ConnectionBanner }> | Outcome;
  close?(): Promise<void> | void;
}

interface ProtocolHandler {
  /**
   * Open one connection (FilePilot 0.9.1+): return an object with listDir,
   * readFile… of its own. Opened by a panel's ctx.openConnection, it runs
   * commands with conn.ssh on the server the panel is for. With open, connect
   * and disconnect are not used.
   */
  open?(config: ConnectConfig, conn: ConnectionContext): Promise<OpenConnection>;
  connect?(config: ConnectConfig): Promise<{ capabilities?: ProtocolCapabilities } | void>;
  disconnect?(): Promise<void> | void;
  listDir(path: string): Promise<RemoteEntry[]>;
  stat(path: string): Promise<RemoteEntry>;
  mkdir?(path: string, recursive: boolean): Promise<void>;
  rmdir?(path: string, recursive: boolean): Promise<void>;
  deleteFile?(path: string): Promise<void>;
  rename?(from: string, to: string): Promise<void>;
  /** Send the file from `offset` in chunks with onChunk, then call onEnd (or onError). */
  readFile(
    path: string,
    offset: number,
    onChunk: (chunk: Uint8Array) => Promise<unknown>,
    onEnd: () => void,
    onError: (error: unknown) => void,
  ): Promise<void> | void;
  writeFileStart?(path: string, offset: number, totalSize: number | null): Promise<WriteSession>;
}

declare const FilePilotAPI: {
  /** A workflow step listed in manifest.json "contributes.steps". */
  registerStep(id: string, run: (params: StepParams, ctx: StepContext) => Promise<Outcome> | Outcome): void;
  /** A command listed in "contributes.commands" (right-click menu of files, command palette, toolbar). */
  registerCommand(id: string, run: (ctx: CommandContext) => Promise<Outcome> | Outcome): void;
  /**
   * Hear about files after they are uploaded (needs "uploads"): a few seconds
   * after uploads stop, one call with them all. A folder upload is one item
   * (isDir). Return a sentence to show it, or nothing to stay quiet.
   */
  onUpload(handler: (files: UploadedFile[]) => Promise<Outcome> | Outcome): void;
  /** Like onUpload, for every change on servers: uploads, deletes, renames, files back from the bin (needs "uploads"). */
  onChange(handler: (files: ChangedFile[]) => Promise<Outcome> | Outcome): void;
  /** A file preview listed in "contributes.previews": return HTML (no scripts). */
  registerPreview(id: string, render: (file: PreviewFile) => Promise<string> | string): void;
  /**
   * A bar above the file list (manifest "contributes.folderViews") in the
   * folders it names, e.g. those with .git, and the folders inside them.
   * FilePilot finds them itself: the plugin hears only of those.
   */
  registerFolderView(id: string, view: FolderViewOptions): void;
  /** A connection type (manifest "protocol"). */
  registerProtocol(scheme: string, handler: ProtocolHandler): void;
  /** A panel (manifest "panels"). */
  registerPanel(id: string, options: PanelOptions): void;
  refreshPanel(id: string): void;
  /** A setting the user fills in on the plugin's page (Plugins view → the plugin → Settings). */
  registerSetting(key: string, options: SettingOptions): void;
  /**
   * A Test button under the settings: check they work without changing
   * anything. Return a sentence (worked), { ok: false, message } (what to
   * fix), with details lines if useful; a thrown error counts as failed.
   */
  registerCheck(run: () => Promise<string | { ok?: boolean; message?: string; details?: string[] } | void>): void;
  /** The value the user saved, else the setting's default, else null. */
  getSetting(key: string): Promise<string | null>;
  saveSetting(key: string, value: string): Promise<void>;
  /** A secret of your own (e.g. one token per account), kept in the system keychain; names are letters, digits, . _ - (up to 64). Saving "" removes it. */
  getSecret(name: string): Promise<string | null>;
  saveSecret(name: string, value: string): Promise<void>;
  /** A short message in FilePilot. */
  notify(title: string, body?: string): Promise<void>;
  /**
   * A web request made by FilePilot (needs "network"). Unlike fetch(), it is
   * not blocked by browser cross-site rules, so any API or webhook works.
   * Only internet addresses: never this computer or the local network.
   * viaRoute: through your route (needs "proxy"), e.g. to ask which address
   * servers see through Tor; it fails while the route is off.
   */
  http(url: string, options?: { method?: string; headers?: Record<string, string>; body?: string; viaRoute?: boolean }): Promise<HttpResponse>;
  /** A line in the plugin's log (Plugins view → the plugin → Log). */
  log(level: 'info' | 'warn' | 'error', message: string): void;
  /** "windows", "mac" or "linux". */
  readonly platform: 'windows' | 'mac' | 'linux';
  /** Like ctx.findProgram, outside a run too, e.g. in a settings Test (needs "programs"). */
  findProgram(candidates: string | string[]): Promise<{ path: string; name: string } | null>;
  /**
   * Keep a program running in the background under a name of yours (needs
   * "programs"), e.g. Tor: no window; FilePilot reads what it writes and
   * stops it when the plugin is turned off and when FilePilot closes. The
   * person allows the program the first time. Arguments as for ctx.launch
   * (no password or key); `cwd` only inside dataFolder().
   */
  startProgram(name: string, program: string, args?: LaunchArg[], options?: { cwd?: string }): Promise<void>;
  /** A program you started: still running, its exit code, its last lines of output; null when none. */
  programStatus(name: string): Promise<{ running: boolean; code: number | null; lines: string[] } | null>;
  /** Stop it; false when it was not running. */
  stopProgram(name: string): Promise<boolean>;
  /** A folder of the plugin's own on this computer (made when needed), e.g. for a program's state (needs "programs"). */
  dataFolder(): Promise<string>;
  /**
   * Send connections through your proxy (needs "proxy"), e.g. Tor's SOCKS
   * port: all of them, or saved connections by id. FilePilot applies it to
   * every connection it opens (the app, syncs, the SSH terminal, AI agents),
   * marks them, and while the proxy does not answer they fail rather than
   * connect without it. Tor gives each SOCKS user name its own circuit: a
   * new one is a new address (then reconnect({ renew: true })). null stops it.
   */
  setRoute(route: RouteSpec | null): Promise<void>;
  /** The saved connections, for the person to choose (names only; needs "proxy"). */
  connections(): Promise<Array<{ id: string; name: string; protocol: string; routable: boolean }>>;
  /**
   * Connect again the open connections a change of your route concerns, in
   * place (their tabs stay); renew: all that use it (a new Tor circuit).
   */
  reconnect(options?: { renew?: boolean }): Promise<{ reconnected: number; failed: string[] }>;
  /** Is a SOCKS5 proxy answering on this computer at this port (Tor Browser: 9150, a Tor service: 9050; needs "proxy")? */
  probeProxy(port: number): Promise<boolean>;
  /** Databases (needs "database"): MySQL / MariaDB, PostgreSQL, SQLite. */
  db: DatabaseAPI;
};
