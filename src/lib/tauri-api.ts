import { invoke } from '@tauri-apps/api/core';
import { rememberOrigin } from './transferOrigins';
import type { ConnectRequest, ConnectionInfo, ConnectionProfile } from '../types/connection';
import type { RemoteEntry } from '../types/file';
import { useConnectionStore } from '../stores/connectionStore';
import { useToastStore } from '../stores/toastStore';

function checkWriteLock(connectionId: string | null) {
  if (!connectionId || connectionId === 'local') return;
  const connState = useConnectionStore.getState();
  const activeProfileId = connState.activeProfileId;
  const profiles = connState.profiles;
  if (activeProfileId) {
    const profile = profiles.find(p => p.id === activeProfileId);
    if (profile && profile.options && (profile.options.legal_hold === 'true' || profile.options.legal_hold_freeze_writes === 'true')) {
      useToastStore.getState().addToast(
        "Preservation Hold Active: Modifications are blocked by Legal Hold.",
        "error",
        8000
      );
      throw new Error("Preservation Hold active: Modifications are blocked by Legal Hold.");
    }
  }
}

// ── Connection ────────────────────────────────────────────────────

export async function connectToServer(request: ConnectRequest): Promise<ConnectionInfo> {
  return invoke('connect_to_server', { request });
}

export async function logFrontendMsg(msg: string): Promise<void> {
  return invoke('log_frontend_msg', { msg });
}

export async function testConnection(request: ConnectRequest): Promise<void> {
  return invoke('test_connection', { request });
}

// ── Cloud drive sign-in (Google Drive, Dropbox, OneDrive) ──

export type DriveService = 'googledrive' | 'dropbox' | 'onedrive';

export interface OAuthSignInResult {
  /** Long-lived token; save it as the connection's password. */
  refresh_token: string;
  /** E-mail / name of the signed-in account, when available. */
  account?: string | null;
}

export interface OAuthClientInfo {
  service: DriveService;
  client_id?: string | null;
  has_client_secret: boolean;
  tenant?: string | null;
  /** This build ships its own client ID for the service. */
  builtin: boolean;
}

/** Opens the provider's consent page in the browser and waits for the result. */
export async function oauthSignIn(
  service: DriveService,
  client?: { clientId?: string; clientSecret?: string; tenant?: string }
): Promise<OAuthSignInResult> {
  return invoke('oauth_sign_in', {
    service,
    clientId: client?.clientId || null,
    clientSecret: client?.clientSecret || null,
    tenant: client?.tenant || null,
  });
}

export async function oauthCancelSignIn(): Promise<void> {
  return invoke('oauth_cancel_sign_in');
}

export async function getOAuthClients(): Promise<OAuthClientInfo[]> {
  return invoke('get_oauth_clients');
}

/** Save the app-wide OAuth app for a service (empty client ID clears it). */
export async function saveOAuthClient(
  service: DriveService,
  clientId: string,
  clientSecret?: string,
  tenant?: string
): Promise<void> {
  return invoke('save_oauth_client', {
    service,
    clientId,
    clientSecret: clientSecret === undefined ? null : clientSecret,
    tenant: tenant || null,
  });
}

export async function disconnectFromServer(connectionId: string): Promise<void> {
  return invoke('disconnect_from_server', { connectionId });
}

export async function getConnectionStatus(): Promise<ConnectionInfo[]> {
  return invoke('get_connection_status');
}

/** Marker in connect errors when a server's SSH host key changed. */
export const HOST_KEY_CHANGED_MARKER = 'REMOTE HOST IDENTIFICATION HAS CHANGED';

/** Forget a trusted SSH host key so the next connect accepts the new one. */
export async function forgetHostKey(host: string, port?: number): Promise<boolean> {
  return invoke('forget_host_key', { host, port });
}

export interface KnownHost {
  algorithm: string;
  fingerprint: string;
  added_at: string;
}

export async function listKnownHosts(): Promise<Record<string, KnownHost>> {
  return invoke('list_known_hosts');
}

/** Time-limited public link for a file on a cloud storage connection. */
export async function generateShareLink(connectionId: string, path: string, expiresSecs?: number): Promise<string> {
  return invoke('generate_share_link', { connectionId, path, expiresSecs });
}

export interface ListingResult {
  resolved_path: string;
  entries: RemoteEntry[];
}

export async function listDirectory(connectionId: string, path: string): Promise<ListingResult> {
  return invoke('list_directory', { connectionId, path });
}

export async function listLocalDirectory(path: string): Promise<ListingResult> {
  return invoke('list_local_directory', { path });
}

export async function createDirectory(connectionId: string, path: string, recursive: boolean = true): Promise<void> {
  checkWriteLock(connectionId);
  return invoke('create_directory', { connectionId, path, recursive });
}

/** A change made on a server (delete, rename, back from the bin), for plugins that may know (the "uploads" permission). */
export interface FileChange {
  connectionId: string;
  change: 'delete' | 'rename' | 'restore';
  path: string;
  isDir: boolean;
  /** A rename's old path. */
  from?: string;
}

/** Say a change happened (files on this computer are not announced). */
export function announceChange(c: FileChange) {
  if (c.connectionId === 'local' || typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('filepilot:file-changed', { detail: c }));
}

export async function deleteEntry(connectionId: string, path: string, isDirectory: boolean): Promise<void> {
  checkWriteLock(connectionId);
  await invoke('delete_entry', { connectionId, path, isDirectory });
  announceChange({ connectionId, change: 'delete', path, isDir: isDirectory });
}

// ── The bin (deleting on a server moves there) ───────────────────────

export interface BinItem {
  id: string;
  name: string;
  original_path: string;
  /** Unix seconds. */
  deleted_at: number;
  is_dir: boolean;
  size?: number | null;
  /** The bin it is in (a connection whose login folder is read-only has one per top folder). */
  bin?: string;
}

export interface BinOutcome {
  path: string;
  item?: BinItem | null;
  error?: string | null;
}

/** Move to the server's bin; then erase what is older than `keepDays`. */
export async function binDelete(connectionId: string, paths: string[], keepDays?: number): Promise<BinOutcome[]> {
  checkWriteLock(connectionId);
  const out = await invoke<BinOutcome[]>('bin_delete', { connectionId, targets: paths.map((path) => ({ path })), keepDays: keepDays ?? null });
  for (const o of Array.isArray(out) ? out : []) if (!o.error) announceChange({ connectionId, change: 'delete', path: o.path, isDir: !!o.item?.is_dir });
  return out;
}

export async function binList(connectionId: string): Promise<{ root: string; roots?: string[]; items: BinItem[] }> {
  return invoke('bin_list', { connectionId });
}

export async function binRestore(connectionId: string, ids: string[]): Promise<{ id: string; restored_to?: string | null; error?: string | null }[]> {
  checkWriteLock(connectionId);
  const out = await invoke<{ id: string; restored_to?: string | null; error?: string | null }[]>('bin_restore', { connectionId, ids });
  for (const o of Array.isArray(out) ? out : []) if (o.restored_to && !o.error) announceChange({ connectionId, change: 'restore', path: o.restored_to, isDir: false });
  return out;
}

/** Erase from the bin for good; no ids: empty it. */
export async function binErase(connectionId: string, ids?: string[]): Promise<number> {
  checkWriteLock(connectionId);
  return invoke('bin_erase', { connectionId, ids: ids ?? null });
}

/** What paths cover (stops after 20,000 entries or 5 s: then not complete). */
export async function measurePaths(connectionId: string, targets: { path: string; isDir: boolean }[]): Promise<{ files: number; folders: number; bytes: number; complete: boolean }> {
  return invoke('measure_paths', { connectionId, targets: targets.map((t) => ({ path: t.path, is_dir: t.isDir })) });
}

/** Files on this computer to the system Recycle Bin. */
export async function moveToRecycleBin(paths: string[]): Promise<void> {
  return invoke('move_to_recycle_bin', { paths });
}

/** Asked before a rename or move; false cancels it (production servers). */
type RenameGuard = (connectionId: string, oldPath: string, newPath: string) => Promise<boolean>;
let renameGuard: RenameGuard | null = null;
export function setRenameGuard(guard: RenameGuard | null): void {
  renameGuard = guard;
}

export async function renameEntry(connectionId: string, oldPath: string, newPath: string): Promise<void> {
  checkWriteLock(connectionId);
  if (renameGuard && !(await renameGuard(connectionId, oldPath, newPath))) {
    throw new Error('Cancelled: nothing was changed on the production server.');
  }
  await invoke('rename_entry', { connectionId, oldPath, newPath });
  announceChange({ connectionId, change: 'rename', path: newPath, from: oldPath, isDir: false });
}

export interface DriveInfo {
  path: string;
  label: string;
  kind: 'fixed' | 'removable' | 'network' | 'cdrom' | 'other';
  total?: number | null;
  free?: number | null;
}

/** This computer's drives with their names and space (USB sticks and shares too). */
export async function driveDetails(): Promise<DriveInfo[]> {
  return invoke('drive_details');
}

export async function getSystemDrives(): Promise<string[]> {
  return invoke('get_system_drives');
}

export interface TreeModes {
  folders: number;
  files: number;
  failed: string[];
  by_server: boolean;
}

/** A folder and everything in it: `dirMode` for its folders, `fileMode` for its files. */
export async function chmodTree(connectionId: string, path: string, dirMode: string, fileMode: string): Promise<TreeModes> {
  checkWriteLock(connectionId);
  return invoke('chmod_tree', { connectionId, path, dirMode, fileMode });
}

export async function setPermissions(connectionId: string, path: string, permissions: string): Promise<void> {
  checkWriteLock(connectionId);
  return invoke('set_permissions', { connectionId, path, permissions });
}

export async function readFileContent(connectionId: string, path: string): Promise<string> {
  return invoke('read_file_content', { connectionId, path });
}

export async function readFileBinary(connectionId: string, path: string): Promise<string> {
  return invoke('read_file_binary', { connectionId, path });
}

export async function writeFileContent(connectionId: string, path: string, content: string): Promise<void> {
  checkWriteLock(connectionId);
  return invoke('write_file_content', { connectionId, path, content });
}

export async function searchFiles(connectionId: string, basePath: string, query: string): Promise<RemoteEntry[]> {
  return invoke('search_files', { connectionId, basePath, query });
}

// ── Transfers ─────────────────────────────────────────────────────

export async function uploadFile(connectionId: string, localPath: string, remotePath: string): Promise<string> {
  checkWriteLock(connectionId);
  const id = await invoke<string>('upload_file', { connectionId, localPath, remotePath });
  rememberOrigin(id, { kind: 'upload', connectionId, localPath, remotePath });
  return id;
}

export async function downloadFile(connectionId: string, remotePath: string, localPath: string): Promise<string> {
  const id = await invoke<string>('download_file', { connectionId, remotePath, localPath });
  rememberOrigin(id, { kind: 'download', connectionId, remotePath, localPath });
  return id;
}

export async function pauseTransfer(id: string): Promise<void> {
  return invoke('pause_transfer', { id });
}

export async function resumeTransfer(id: string): Promise<void> {
  return invoke('resume_transfer', { id });
}

export async function cancelTransfer(id: string): Promise<void> {
  return invoke('cancel_transfer', { id });
}

export async function setTransferSpeedLimit(id: string, limit: number): Promise<void> {
  return invoke('set_transfer_speed_limit', { id, limit });
}

export async function setGlobalSpeedLimit(limit: number): Promise<void> {
  return invoke('set_global_speed_limit', { limit });
}

export async function getGlobalSpeedLimit(): Promise<number> {
  return invoke('get_global_speed_limit');
}

/** Apply bandwidth settings saved in Settings to transfers right away. */
export async function reloadBandwidthSettings(): Promise<void> {
  return invoke('reload_bandwidth_settings');
}

export async function exportTransferAuditLog(history: any[]): Promise<boolean> {
  return invoke('export_transfer_audit_log', { history });
}

export async function migrateFolders(
  srcConnId: string | null,
  srcPath: string,
  destConnId: string | null,
  destPath: string,
  deleteSource: boolean,
  options: { skipUnchanged?: boolean; concurrency?: number; exclude?: string[] } = {}
): Promise<string> {
  checkWriteLock(destConnId);
  if (deleteSource) {
    checkWriteLock(srcConnId);
  }
  const id = await invoke<string>('migrate_folders', {
    srcConnId,
    srcPath,
    destConnId,
    destPath,
    deleteSource,
    skipUnchanged: options.skipUnchanged ?? false,
    concurrency: options.concurrency ?? 4,
    exclude: options.exclude ?? [],
  });
  rememberOrigin(id, { kind: 'migrate', srcConnId, srcPath, destConnId, destPath, deleteSource, options });
  return id;
}

/** What a folder copy would do (counts only; nothing is changed). */
export interface MigrationPreview {
  files: number;
  bytes: number;
  to_copy: number;
  bytes_to_copy: number;
  unchanged: number;
  links_skipped: number;
  /** Files and folders left out by the exclude patterns. */
  excluded?: number;
}

export async function previewMigration(
  srcConnId: string | null,
  srcPath: string,
  destConnId: string | null,
  destPath: string,
  skipUnchanged: boolean,
  exclude: string[] = []
): Promise<MigrationPreview> {
  return invoke('preview_migration', { srcConnId, srcPath, destConnId, destPath, skipUnchanged, exclude });
}

/** Result of a folder transfer (sent as a "transfer-report" event). */
export interface FolderTransferReport {
  files_total: number;
  copied: number;
  skipped: number;
  conflicts: number;
  bytes_copied: number;
  failed: [string, string][];
  links_skipped: string[];
  server_side_copy: boolean;
  excluded?: number;
  /** Special files and impossible names, not copied. */
  left_out?: number;
  /** Where the copied files went (at most 5000). */
  copied_paths?: string[];
}

// ── Profiles ──────────────────────────────────────────────────────

export async function saveProfile(profile: ConnectionProfile, password?: string): Promise<void> {
  return invoke('save_profile', { profile, password });
}

export async function listProfiles(): Promise<ConnectionProfile[]> {
  return invoke('list_profiles');
}

export async function deleteProfile(id: string): Promise<void> {
  return invoke('delete_profile', { id });
}

export async function updateProfile(profile: ConnectionProfile, password?: string): Promise<void> {
  return invoke('update_profile', { profile, password });
}

export async function duplicateProfile(id: string): Promise<void> {
  return invoke('duplicate_profile', { id });
}

// ── Security ──────────────────────────────────────────────────────

export async function isMasterPasswordSet(): Promise<boolean> {
  return invoke('is_master_password_set');
}

export async function setupMasterPassword(password: string): Promise<void> {
  return invoke('setup_master_password', { password });
}

export async function unlockCredentials(password: string): Promise<boolean> {
  return invoke('unlock_credentials', { password });
}

export async function lockCredentials(): Promise<void> {
  return invoke('lock_credentials');
}

export async function isCredentialsUnlocked(): Promise<boolean> {
  return invoke('is_credentials_unlocked');
}

// ── Settings ──────────────────────────────────────────────────────

export interface AppInfo {
  name: string;
  version: string;
  supported_protocols: string[];
}

export async function getAppInfo(): Promise<AppInfo> {
  return invoke('get_app_info');
}

export async function saveSetting(key: string, value: string): Promise<void> {
  return invoke('save_setting', { key, value });
}

export async function getSetting(key: string): Promise<string | null> {
  return invoke('get_setting', { key });
}

export async function testWebhookNotification(): Promise<void> {
  return invoke('test_webhook_notification');
}

export async function fetchVaultProfiles(vaultId: string, url: string, token: string): Promise<any> {
  return invoke('fetch_vault_profiles', { vaultId, url, token });
}

/** Check a vault URL/token without saving anything. */
export async function testVaultConnection(url: string, token: string): Promise<{ vault_name: string; count: number }> {
  return invoke('test_vault_connection', { url, token });
}

export async function getFileMetadata(connectionId: string, path: string): Promise<any> {
  return invoke('get_file_metadata', { connectionId, path });
}

export async function downloadUrlToPath(
  url: string,
  destConnectionId: string | null,
  destPath: string
): Promise<void> {
  return invoke('download_url_to_path', { url, destConnectionId, destPath });
}

// ── Queue XML ─────────────────────────────────────────────────────

export async function exportQueueToXml(xmlContent: string): Promise<boolean> {
  return invoke('export_queue_to_xml', { xmlContent });
}

export async function importQueueFromXml(): Promise<string | null> {
  return invoke('import_queue_from_xml');
}

// ── Scheduler ─────────────────────────────────────────────────────

export interface SyncJobOptions {
  /** Leave files alone the destination already has (same size, not older). */
  skip_unchanged: boolean;
  concurrency: number;
  /** Exclude patterns, e.g. "node_modules", "*.tmp", "/build". */
  exclude: string[];
}

export interface SyncJob {
  id: string;
  name: string;
  /** null = this computer. */
  source_profile?: string | null;
  source_path: string;
  dest_profile?: string | null;
  dest_path: string;
  direction: string;
  schedule: string;
  enabled: number;
  last_run?: string | null;
  created_at: string;
  last_status?: 'success' | 'partial' | 'failed' | 'cancelled' | null;
  last_message?: string | null;
  last_duration_ms?: number | null;
  /** SyncJobOptions as JSON. */
  options?: string | null;
}

export interface SyncJobInput {
  name: string;
  source_profile: string | null;
  source_path: string;
  dest_profile: string | null;
  dest_path: string;
  schedule: string;
  options: SyncJobOptions;
}

export const DEFAULT_JOB_OPTIONS: SyncJobOptions = { skip_unchanged: true, concurrency: 4, exclude: [] };

export function jobOptions(job: SyncJob): SyncJobOptions {
  try {
    return { ...DEFAULT_JOB_OPTIONS, ...(job.options ? JSON.parse(job.options) : {}) };
  } catch {
    return DEFAULT_JOB_OPTIONS;
  }
}

/** Sent when a scheduled job run ends. */
export interface SyncJobFinished {
  job_id: string;
  name: string;
  transfer_id: string;
  status: 'success' | 'partial' | 'failed' | 'cancelled';
  message: string;
  conflicts: number;
}

export async function listSyncJobs(): Promise<SyncJob[]> {
  return invoke('list_sync_jobs');
}

export async function createSyncJob(job: SyncJobInput): Promise<string> {
  return invoke('create_sync_job', { job });
}

export async function updateSyncJob(id: string, job: SyncJobInput): Promise<void> {
  return invoke('update_sync_job', { id, job });
}

export async function deleteSyncJob(id: string): Promise<void> {
  return invoke('delete_sync_job', { id });
}

export async function toggleSyncJob(id: string, enabled: boolean): Promise<void> {
  return invoke('toggle_sync_job', { id, enabled });
}

/** Run a job now; returns its transfer id. */
export async function runSyncJobNow(id: string): Promise<string> {
  return invoke('run_sync_job_now', { id });
}

export async function cancelSyncJob(id: string): Promise<boolean> {
  return invoke('cancel_sync_job', { id });
}

/** Jobs running now: job id → transfer id. */
export async function runningSyncJobs(): Promise<Record<string, string>> {
  return invoke('running_sync_jobs');
}

/** Next run times of a schedule (ISO strings). */
export async function previewSchedule(schedule: string, count = 3): Promise<string[]> {
  return invoke('preview_schedule', { schedule, count });
}

export interface SyncConflictRecord {
  id: string;
  job_id: string;
  file_path: string;
  /** The job's source copy. */
  local_path: string;
  /** The job's destination copy. */
  remote_path: string;
  local_size?: number | null;
  local_mtime?: string | null;
  remote_size?: number | null;
  remote_mtime?: string | null;
}

export async function getUnresolvedConflicts(): Promise<SyncConflictRecord[]> {
  return invoke('get_unresolved_conflicts');
}

/** "source": copy the source on the next run; "dest": keep the
 *  destination's copy; "skip": decide later. */
export async function resolveSyncConflict(conflictId: string, resolution: 'source' | 'dest' | 'skip'): Promise<void> {
  return invoke('resolve_conflict', { conflictId, resolution });
}

// ── E2EE Profiles Sync ────────────────────────────────────────────

export async function exportEncryptedProfiles(): Promise<boolean> {
  return invoke('export_encrypted_profiles');
}

export async function importEncryptedProfiles(): Promise<boolean> {
  return invoke('import_encrypted_profiles');
}

export async function toggleDevtools(): Promise<void> {
  return invoke('toggle_devtools');
}

export interface WebResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  body: string;
}

/**
 * A web request made by the app (not the web view, whose cross-site rules
 * would block webhooks and APIs). `publicOnly`: internet addresses only.
 */
export async function webRequest(request: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  publicOnly?: boolean;
  /** Through this plugin's route (Tor). */
  routeOwner?: string;
  /** Through a saved SSH connection (its credentials): the address as that server sees it. */
  via?: unknown;
}): Promise<WebResponse> {
  return invoke('web_request', {
    request: {
      url: request.url,
      method: request.method ?? 'GET',
      headers: request.headers ?? {},
      body: request.body,
      public_only: !!request.publicOnly,
      route_owner: request.routeOwner ?? null,
      via: request.via ?? null,
    },
  });
}

export async function executeSshCommand(credentials: any, command: string): Promise<string> {
  return invoke('execute_ssh_command', { credentials, command });
}

export async function encryptFile(srcPath: string, destPath: string, password: string): Promise<void> {
  return invoke('encrypt_file', { srcPath, destPath, password });
}

export async function decryptFile(srcPath: string, destPath: string, password: string): Promise<void> {
  return invoke('decrypt_file', { srcPath, destPath, password });
}

export async function getGitStatus(path: string): Promise<Record<string, 'modified' | 'staged' | 'untracked'>> {
  return invoke('get_git_status', { path });
}

export async function backupRevertFile(connectionId: string, path: string): Promise<string> {
  return invoke('backup_revert_file', { connectionId, path });
}

// ── External editor ─────────────────────────────────────────────────────

export interface ExternalEdit {
  id: string;
  connection_id: string;
  remote_path: string;
  local_path: string;
  name: string;
}

/** Download a server file, open it in `editor` (or the default app) and
 *  upload it again on every save. */
export async function editExternally(connectionId: string, remotePath: string, editor?: string): Promise<ExternalEdit> {
  return invoke('edit_externally', { connectionId, remotePath, editor: editor || null });
}

export async function stopExternalEdit(id: string): Promise<void> {
  return invoke('stop_external_edit', { id });
}

export async function listExternalEdits(): Promise<ExternalEdit[]> {
  return invoke('list_external_edits');
}

// ── SSH keys ────────────────────────────────────────────────────────────

export interface SshKeyInfo {
  path: string;
  public_key: string;
}

export async function listSshKeys(): Promise<SshKeyInfo[]> {
  return invoke('list_ssh_keys');
}

export async function createSshKey(name: string, comment: string): Promise<SshKeyInfo> {
  return invoke('create_ssh_key', { name, comment });
}

/** Add a public key to authorized_keys on an open SFTP connection; false if it was there. */
export async function installSshKey(connectionId: string, publicKey: string): Promise<boolean> {
  return invoke('install_ssh_key', { connectionId, publicKey });
}

// ── Programs on this computer (plugins with "programs") ───────────────────

export interface FoundProgram {
  path: string;
  name: string;
  /** Its icon as a PNG data URL (Windows), when it could be read. */
  icon: string | null;
}

/** One word of a command line, or a file FilePilot makes for it (programs.rs). */
export type LaunchArg =
  | { kind: 'text'; value: string }
  | { kind: 'tempFile'; text: string; name?: string; executable?: boolean; keyFormat?: 'ppk' | 'openssh' }
  /** The connection's password, in a file (the backend reads it from the keychain). */
  | { kind: 'password' }
  /** The connection's private key as this kind of file. */
  | { kind: 'key'; format: 'ppk' | 'openssh' };

/** The connection a program is opened for, as the app holds it (its secrets are looked up by the backend). */
export interface LaunchConnection {
  /** The typed password, or the keychain reference of a saved one. */
  password?: string;
  profileId?: string | null;
  options?: Record<string, string>;
}

export interface LaunchOutput {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** The first of these names or paths that is on this computer. */
export async function findProgram(candidates: string[]): Promise<FoundProgram | null> {
  return invoke('find_program', { candidates });
}

export async function programInfo(program: string): Promise<FoundProgram | null> {
  return invoke('program_info', { program });
}

export async function launchProgram(
  program: string,
  args: LaunchArg[],
  options: { cwd?: string; wait?: boolean; timeoutSecs?: number; keepFilesSecs?: number; connection?: LaunchConnection | null } = {},
): Promise<LaunchOutput | null> {
  return invoke('launch_program', { program, args, connection: options.connection ?? null, cwd: options.cwd ?? null, wait: options.wait ?? false, timeoutSecs: options.timeoutSecs ?? null, keepFilesSecs: options.keepFilesSecs ?? null });
}

/** A server's file downloaded to a temporary folder (kept until FilePilot closes): its local path. */
export async function localCopy(connectionId: string, path: string): Promise<string> {
  return invoke('local_copy', { connectionId, path });
}

// ── Routes and background programs (plugins with "proxy" / "programs") ─────

export interface RouteInput {
  label: string;
  proxyType?: 'socks5' | 'http';
  host: string;
  port: number;
  username?: string;
  password?: string;
  all?: boolean;
  profiles?: string[];
  /** With all: saved connections that go directly all the same. */
  except?: string[];
}

export async function setPluginRoute(pluginId: string, route: RouteInput | null): Promise<void> {
  return invoke('set_plugin_route', { pluginId, route });
}

/** Is a SOCKS5 proxy answering on this computer at `port`? */
export async function probeLocalSocks(port: number): Promise<boolean> {
  return invoke('probe_local_socks', { port });
}

export interface BackgroundStatus {
  running: boolean;
  code: number | null;
  lines: string[];
}

export async function startBackgroundProgram(key: string, program: string, args: LaunchArg[], options: { connection?: LaunchConnection | null; cwd?: string } = {}): Promise<void> {
  return invoke('start_background_program', { key, program, args, connection: options.connection ?? null, cwd: options.cwd ?? null });
}

export async function backgroundProgramStatus(key: string): Promise<BackgroundStatus | null> {
  return invoke('background_program_status', { key });
}

/** Stop a background program, or all of a plugin's with "<plugin id>:". */
export async function stopBackgroundProgram(key: string): Promise<boolean> {
  return invoke('stop_background_program', { key });
}

export async function pluginDataFolder(pluginId: string): Promise<string> {
  return invoke('plugin_data_folder', { pluginId });
}

// ── Git for plugins ("git" permission) ─────────────────────────────────────

export interface GitOutput {
  code: number;
  stdout: string;
  stderr: string;
  /** "read" (history, status) or "change" (asked first). */
  kind: 'read' | 'change';
}

/** Whether a plugin's git command reads or changes (refused when not allowed). */
export async function gitCommandKind(args: string[]): Promise<'read' | 'change'> {
  return invoke('git_command_kind', { args });
}

export async function runGit(cwd: string, args: string[], timeoutSecs?: number): Promise<GitOutput> {
  return invoke('run_git', { cwd, args, timeoutSecs: timeoutSecs ?? null });
}

export async function runGitRemote(credentials: unknown, cwd: string, args: string[]): Promise<GitOutput> {
  return invoke('run_git_remote', { credentials, cwd, args });
}

/** The folder at or above `path` on this computer that holds `name` (e.g. ".git"). */
export async function findUpward(path: string, name: string): Promise<string | null> {
  return invoke('find_upward', { path, name });
}
