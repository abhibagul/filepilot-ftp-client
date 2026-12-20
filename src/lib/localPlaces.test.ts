import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/path', () => ({
  homeDir: async () => 'C:\\Users\\me',
  desktopDir: async () => 'C:\\Users\\me\\Desktop',
  documentDir: async () => 'C:\\Users\\me\\Documents',
  downloadDir: async () => 'C:\\Users\\me\\Downloads',
  pictureDir: async () => 'C:\\Users\\me\\Pictures',
  // Not set up on this system.
  audioDir: async () => {
    throw new Error('no music folder');
  },
  // The same as Home (Linux without XDG folders does this).
  videoDir: async () => 'C:\\Users\\me\\',
}));

import { localPlaces, samePath } from './localPlaces';

describe('the usual folders of this computer', () => {
  it('lists those the system has, each once, in the usual order', async () => {
    const places = await localPlaces();
    expect(places.map((p) => p.label)).toEqual(['Home', 'Desktop', 'Documents', 'Downloads', 'Pictures']);
    expect(places.find((p) => p.id === 'downloads')?.path).toBe('C:\\Users\\me\\Downloads');
  });

  it('knows a folder whatever its slashes or case', () => {
    expect(samePath('C:\\Users\\me\\Downloads\\', 'c:/users/me/downloads')).toBe(true);
    expect(samePath('/home/me', '/home/me/')).toBe(true);
    expect(samePath('/home/me', '/home/me2')).toBe(false);
    expect(samePath('', '')).toBe(false);
  });
});
