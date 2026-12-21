export type Protocol =
  | 'sftp' | 'ftp' | 'ftps' | 'webdav'
  | 's3' | 'oss' | 'cos' | 'obs' | 'gcs' | 'azureblob'
  | 'googledrive' | 'dropbox' | 'onedrive' | 'local'
  | string;

export interface ConnectionProfile {
  id: string;
  name: string;
  protocol: Protocol;
  host: string;
  port?: number;
  username?: string;
  credential_id?: string;
  options: Record<string, string>;
  folder?: string;
  tags: string[];
  created_at?: string;
  updated_at?: string;
}

export interface ProviderCapabilities {
  can_resume: boolean;
  can_append?: boolean;
  can_random_write?: boolean;
  atomic_upload?: boolean;
  can_presign?: boolean;
  can_rename: boolean;
  can_chmod: boolean;
  can_symlink: boolean;
  can_set_modified: boolean;
  can_server_side_copy: boolean;
  max_parallel?: number | null;
}

export interface ConnectionInfo {
  connection_id: string;
  protocol: string;
  host: string;
  connected: boolean;
  /** Human-readable provider name, e.g. "Alibaba Cloud OSS". */
  display_name?: string;
  capabilities?: ProviderCapabilities;
  /** The plugin route it goes through ("Tor"), if any. */
  route?: string | null;
}

/** Credentials for SSH commands (terminal, remote search, archives). */
export interface SshCredentials {
  host: string;
  port?: number;
  username?: string;
  password?: string;
  options?: Record<string, string>;
  profile_id?: string;
}

export interface ConnectRequest {
  protocol: Protocol;
  host: string;
  port?: number;
  username?: string;
  password?: string;
  options?: Record<string, string>;
  profile_id?: string;
}
