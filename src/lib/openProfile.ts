/**
 * Open a saved connection profile in the current tab.
 *
 * If the profile is already connected, its existing session is reused rather
 * than opening a duplicate connection. `path` opens a specific folder
 * (bookmarks); otherwise the server's home folder is shown.
 */
import { useConnectionStore } from '../stores/connectionStore';
import { useFileSystemStore } from '../stores/fileSystemStore';
import type { ConnectionProfile } from '../types/connection';

export async function openProfile(profile: ConnectionProfile, path?: string): Promise<void> {
  const cs = useConnectionStore.getState();
  const existing = Object.values(cs.sessions).find((s) => s.profileId === profile.id);
  const fs = useFileSystemStore.getState();

  if (existing) {
    const id = existing.info.connection_id;
    if (fs.leftConnectionId === id) {
      // Shown in the left pane of this tab: navigate there.
      fs.setActivePane('local');
      if (path) await fs.navigateLocal(path);
      return;
    }
    const tab = fs.tabs.find((t) => t.id === fs.activeTabId);
    if (tab?.connectionId !== id) {
      fs.updateTabConnection(id, existing.info.host);
      await fs.navigateRemote(id, path || '.');
    } else if (path) {
      await fs.navigateRemote(id, path);
    }
    fs.setActivePane('remote');
    return;
  }

  await cs.connect(
    {
      protocol: profile.protocol,
      host: profile.host,
      port: profile.port,
      username: profile.username,
      password: profile.credential_id || undefined,
      options: profile.options,
    },
    profile.id,
    path
  );
  useFileSystemStore.getState().setActivePane('remote');
}
