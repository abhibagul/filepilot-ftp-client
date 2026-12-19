import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { IdNames } from '../components/file-browser/columns';

const cache = new Map<string, Promise<IdNames>>();
const EMPTY: IdNames = { users: {}, groups: {} };

/** The server's user and group names (SFTP lists numeric ids). Asked once per connection. */
export function idNamesFor(connectionId: string): Promise<IdNames> {
  let p = cache.get(connectionId);
  if (!p) {
    p = invoke<IdNames>('id_names', { connectionId }).catch(() => EMPTY);
    cache.set(connectionId, p);
  }
  return p;
}

/** Names for `connectionId` when `needed` (the owner or group column shows). */
export function useIdNames(connectionId: string | null, needed: boolean): IdNames | undefined {
  const [names, setNames] = useState<IdNames | undefined>(undefined);
  useEffect(() => {
    if (!needed || !connectionId || connectionId === 'local') {
      setNames(undefined);
      return;
    }
    let live = true;
    void idNamesFor(connectionId).then((n) => live && setNames(n));
    return () => {
      live = false;
    };
  }, [connectionId, needed]);
  return names;
}
