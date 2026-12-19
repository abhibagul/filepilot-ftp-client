export type TransferStatus = 'queued' | 'inprogress' | 'paused' | 'completed' | 'failed' | 'cancelled';

export interface TransferProgress {
  id: string;
  source_path: string;
  dest_path: string;
  is_upload: boolean;
  total_bytes?: number;
  transferred_bytes: number;
  speed_bps: number;
  eta_seconds?: number;
  status: TransferStatus;
  error?: string;
  /** The server the transfer runs on (from transfer events), if any. */
  connection_id?: string | null;
  /** When it finished (ms since 1970), set by the app for its history. */
  finished_at?: number;
}
