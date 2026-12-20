/**
 * How each transfer was started, by its id, so a failed one can be started
 * again exactly so. (Its progress events do not say: a copy between two
 * servers reports only one of them.) Kept for this session; the 300 newest.
 */
export type TransferOrigin =
  | { kind: 'upload'; connectionId: string; localPath: string; remotePath: string }
  | { kind: 'download'; connectionId: string; remotePath: string; localPath: string }
  | {
      kind: 'migrate';
      srcConnId: string | null;
      srcPath: string;
      destConnId: string | null;
      destPath: string;
      deleteSource: boolean;
      options: { skipUnchanged?: boolean; concurrency?: number; exclude?: string[] };
    };

const MAX = 300;
const origins = new Map<string, TransferOrigin>();

export function rememberOrigin(id: string, origin: TransferOrigin): void {
  origins.set(id, origin);
  // Retry is offered for what the history shows (its 100 newest): the oldest
  // beyond 1000 go, so a long session does not keep every transfer ever made.
  while (origins.size > 1000) origins.delete(origins.keys().next().value as string);
  if (origins.size > MAX) origins.delete(origins.keys().next().value as string);
}

export function originOf(id: string): TransferOrigin | undefined {
  return origins.get(id);
}

export function forgetOrigin(id: string): void {
  origins.delete(id);
}
