export type EntryType = 'file' | 'directory' | 'symlink' | 'other';

export interface RemoteEntry {
  name: string;
  path: string;
  entry_type: EntryType;
  size?: number;
  modified?: string;
  permissions?: string;
  owner?: string;
  group?: string;
}
