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
  /** Read a file you were given (needs "files:read"). */
  readFile(path: string): Promise<Uint8Array>;
  readText(path: string): Promise<string>;
  /** Save a file next to the files you were given (needs "files:write"). */
  writeFile(path: string, data: Uint8Array | string): Promise<void>;
  /** Run a shell command on the server you were given (needs "ssh"; the user allows it once per server). */
  ssh(command: string): Promise<string>;
}

interface StepContext extends PluginContext {
  /** A test run: say what you would do, change nothing (only steps with "changes": false are called in test runs). */
  testRun: boolean;
}

interface CommandContext extends PluginContext {
  /** The files the user chose. */
  files: PluginFile[];
  /** The server they are on (its name), or null for this computer. */
  server: string | null;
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

/** What a step or command reports: a message, or nothing. */
type Outcome = string | { message?: string } | void;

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
  /** The panel's HTML (no scripts). Buttons with data-action="…" call onAction. */
  render(): Promise<string> | string;
  /** A button was clicked; `values` has the panel's inputs by name. Return false to keep the panel as it is (it is drawn again otherwise). */
  onAction?(action: string, values: Record<string, string | boolean>): unknown;
}

interface SettingOptions {
  label: string;
  type?: 'text' | 'password' | 'number' | 'boolean';
  default?: unknown;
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
  /** A file preview listed in "contributes.previews": return HTML (no scripts). */
  registerPreview(id: string, render: (file: PreviewFile) => Promise<string> | string): void;
  /** A connection type (manifest "protocol"). */
  registerProtocol(scheme: string, handler: ProtocolHandler): void;
  /** A panel (manifest "panels"). */
  registerPanel(id: string, options: PanelOptions): void;
  refreshPanel(id: string): void;
  /** A setting the user fills in on the plugin's page (Plugins view → the plugin → Settings). */
  registerSetting(key: string, options: SettingOptions): void;
  /** The value the user saved, else the setting's default, else null. */
  getSetting(key: string): Promise<string | null>;
  saveSetting(key: string, value: string): Promise<void>;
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
};
