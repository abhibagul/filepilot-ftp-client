/**
 * Open a saved connection profile in the current tab.
 *
 * If the profile is already connected, its existing session is reused rather
 * than opening a duplicate connection. `path` opens a specific folder
 * (bookmarks); otherwise the server's home folder is shown.
 */
import { useConnectionStore } from '../stores/connectionStore';
import { useFileSystemStore, frontFileTab } from '../stores/fileSystemStore';
import type { ConnectionProfile } from '../types/connection';
import { withPasswordPrompt } from './profilePassword';
import { startRemoteFolder } from './connectionMeta';

export async function openProfile(profile: ConnectionProfile, path?: string): Promise<void> {
  const cs = useConnectionStore.getState();
  const existing = Object.values(cs.sessions).find((s) => s.profileId === profile.id);
  // Never into a plugin page or another tool tab: a files tab comes forward.
  if (frontFileTab(existing?.info.connection_id) && existing) {
    if (path) await useFileSystemStore.getState().navigateRemote(existing.info.connection_id, path);
    useFileSystemStore.getState().setActivePane('remote');
    return;
  }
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

  // Asks for the password when none is saved or the server rejects it.
  await withPasswordPrompt(
    profile,
    (typed) =>
      cs.connect(
        {
          protocol: profile.protocol,
          host: profile.host,
          port: profile.port,
          username: profile.username,
          password: typed ?? (profile.credential_id || undefined),
          options: profile.options,
        },
        profile.id,
        startRemoteFolder(profile, path)
      ),
    () => useConnectionStore.getState().loadProfiles()
  );
  // The site's local folder, when set and the left pane shows this computer.
  const local = profile.options?.ui_start_local?.trim();
  const after = useFileSystemStore.getState();
  if (local && !after.leftConnectionId) await after.navigateLocal(local).catch(() => {});
  useFileSystemStore.getState().setActivePane('remote');
}
