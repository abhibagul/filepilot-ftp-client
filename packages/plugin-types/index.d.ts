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
  /** Run a shell command on the server you were given (needs "ssh"; the user allows it once per server). */
  ssh(command: string): Promise<string>;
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
   * onAction; data-confirm="Clear everything?" asks first.
   */
  render(): Promise<string> | string;
  /** A button was clicked; `values` has the panel's inputs by name. Return false to keep the panel as it is (it is drawn again otherwise). */
  onAction?(action: string, values: Record<string, string | boolean>): unknown;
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

interface ProtocolHandler {
  connect(config: ConnectConfig): Promise<{ capabilities?: ProtocolCapabilities } | void>;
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
   */
  http(url: string, options?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<HttpResponse>;
  /** A line in the plugin's log (Plugins view → the plugin → Log). */
  log(level: 'info' | 'warn' | 'error', message: string): void;
  /** "windows", "mac" or "linux". */
  readonly platform: 'windows' | 'mac' | 'linux';
  /** Like ctx.findProgram, outside a run too, e.g. in a settings Test (needs "programs"). */
  findProgram(candidates: string | string[]): Promise<{ path: string; name: string } | null>;
};
