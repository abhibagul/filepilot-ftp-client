/**
 * The usual folders of this computer (Home, Desktop, Documents, Downloads,
 * Pictures, Music, Videos), where the system keeps them: Windows, macOS
 * and Linux name and place them differently. Looked up once.
 */
import { useEffect, useState } from 'react';

export type PlaceId = 'home' | 'desktop' | 'documents' | 'downloads' | 'pictures' | 'music' | 'videos';

export interface LocalPlace {
  id: PlaceId;
  label: string;
  path: string;
}

let cached: Promise<LocalPlace[]> | null = null;

export function localPlaces(): Promise<LocalPlace[]> {
  if (!cached) {
    cached = (async () => {
      try {
        const p = await import('@tauri-apps/api/path');
        const wanted: [PlaceId, string, () => Promise<string>][] = [
          ['home', 'Home', p.homeDir],
          ['desktop', 'Desktop', p.desktopDir],
          ['documents', 'Documents', p.documentDir],
          ['downloads', 'Downloads', p.downloadDir],
          ['pictures', 'Pictures', p.pictureDir],
          ['music', 'Music', p.audioDir],
          ['videos', 'Videos', p.videoDir],
        ];
        const found: LocalPlace[] = [];
        const seen = new Set<string>();
        for (const [id, label, get] of wanted) {
          const path = await get().catch(() => '');
          const key = typeof path === 'string' ? path.replace(/[/\\]+$/, '').toLowerCase() : '';
          // Not set up on this system, or the same folder twice (Linux without XDG folders).
          if (!key || seen.has(key)) continue;
          seen.add(key);
          found.push({ id, label, path });
        }
        return found;
      } catch {
        return [];
      }
    })();
  }
  return cached;
}

export function useLocalPlaces(): LocalPlace[] {
  const [places, setPlaces] = useState<LocalPlace[]>([]);
  useEffect(() => {
    let live = true;
    void localPlaces().then((p) => live && setPlaces(p));
    return () => {
      live = false;
    };
  }, []);
  return places;
}

/** Same folder, whatever the slashes, trailing separator or (Windows) case. */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return !!a && !!b && norm(a) === norm(b);
}
