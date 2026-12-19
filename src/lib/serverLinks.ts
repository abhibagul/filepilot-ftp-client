/**
 * sftp:// and ftp:// links opened from elsewhere: a saved connection for that
 * server opens at once (in the link's folder); any other server opens the
 * New connection window filled in, to check before connecting.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { parseServerUrl, matchingProfile } from './serverUrl';
import { useConnectionStore } from '../stores/connectionStore';
import { useToastStore } from '../stores/toastStore';
import { openProfile } from './openProfile';

export const OPEN_URL_EVENT = 'open-connection-from-url';

export async function openServerLink(link: string): Promise<void> {
  const url = parseServerUrl(link);
  if (!url) {
    useToastStore.getState().addToast(`Not a server link FilePilot can open: ${link}`, 'warning', 6000);
    return;
  }
  const profile = matchingProfile(url, useConnectionStore.getState().profiles);
  if (profile) {
    try {
      await openProfile(profile, url.path);
    } catch (err) {
      useToastStore.getState().addToast(`Could not open ${profile.name}: ${err}`, 'error', 8000);
    }
    return;
  }
  window.dispatchEvent(new CustomEvent(OPEN_URL_EVENT, { detail: url }));
}

/** Links from a second start, and the one FilePilot was started with. */
export async function installServerLinks(): Promise<() => void> {
  const unlisten = await listen<string>('server-link', (e) => void openServerLink(e.payload)).catch(() => () => {});
  // Saved connections must be known first, to open a matching one.
  const waitForProfiles = () =>
    new Promise<void>((resolve) => {
      if (useConnectionStore.getState().profilesLoaded) return resolve();
      const stop = useConnectionStore.subscribe((s) => {
        if (s.profilesLoaded) {
          stop();
          resolve();
        }
      });
    });
  const first = await invoke<string | null>('take_launch_link').catch(() => null);
  if (first) {
    await waitForProfiles();
    await openServerLink(first);
  }
  return unlisten;
}
