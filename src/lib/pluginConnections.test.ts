// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ssh: Array<{ host: string; command: string }> = [];
const connects: any[] = [];
vi.mock('./tauri-api', () => ({
  getSetting: vi.fn(async () => 'true'),
  saveSetting: vi.fn(async () => {}),
  executeSshCommand: vi.fn(async (credentials: any, command: string) => {
    ssh.push({ host: credentials.host, command });
    return 'ok';
  }),
  connectToServer: vi.fn(async (request: any) => {
    connects.push(request);
    return { connection_id: `k${connects.length}`, host: request.host, protocol: 'Custom', connected: true };
  }),
  disconnectFromServer: vi.fn(async () => {}),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));

import { connectionSsh, noteConnected, noteDisconnected, openPluginConnection, runBannerAction, usePluginConnections, _throughForTests } from './pluginConnections';
import { useConnectionStore } from '../stores/connectionStore';
import { useFileSystemStore } from '../stores/fileSystemStore';

const ID = 'com.filepilot.docker';
const consent = vi.fn(async () => {});

beforeEach(() => {
  ssh.length = 0;
  connects.length = 0;
  _throughForTests().clear();
  usePluginConnections.setState({ banners: {}, busy: {} });
  useConnectionStore.setState({
    profiles: [
      { id: 'p1', name: 'Docker box', host: 'box.test', protocol: 'sftp', options: {}, tags: [], folder: '/' },
      { id: 'p2', name: 'Live', host: 'live.test', protocol: 'sftp', options: { ui_production: 'true' }, tags: [], folder: '/' },
    ] as never,
    sessions: {
      c1: { info: { connection_id: 'c1', host: 'box.test', protocol: 'sftp', connected: true }, profileId: 'p1', request: { protocol: 'sftp', host: 'box.test', port: 22, username: 'fp', options: {} } },
      c2: { info: { connection_id: 'c2', host: 'live.test', protocol: 'sftp', connected: true }, profileId: 'p2', request: { protocol: 'sftp', host: 'live.test', port: 22, username: 'fp', options: {} } },
    } as never,
  });
  vi.spyOn(useFileSystemStore.getState(), 'navigateRemote').mockResolvedValue();
});

describe('a plugin connection through a server', () => {
  it('opens in a file tab, runs its commands on that server, shows its note, and comes to the front when open', async () => {
    const tabs = useFileSystemStore.getState().tabs.length;
    await openPluginConnection(ID, 'Docker', 'docker', 'c1', { title: 'shop-db-1 · container', options: { container: 'shop-db-1', fp_session: 'x', plugin_id: 'evil' }, path: '/etc/mysql' });
    const request = connects[0];
    expect(request.protocol).toBe('custom');
    expect(request.host).toBe('shop-db-1 · container');
    // FilePilot's own options cannot be given by the plugin.
    expect(request.options).toMatchObject({ container: 'shop-db-1', plugin_id: ID, custom_protocol_name: 'docker' });
    const session = request.options.fp_session;
    expect(session).not.toBe('x');
    const fs = useFileSystemStore.getState();
    expect(fs.tabs.length).toBe(tabs + 1);
    expect(fs.tabs.find((t) => t.id === fs.activeTabId)?.connectionId).toBe('k1');
    expect(fs.navigateRemote).toHaveBeenCalledWith('k1', '/etc/mysql');

    // The plugin's answer to connect: its note above the files.
    noteConnected(session, { banner: { text: 'Inside shop-db-1', tone: 'warn', actions: [{ id: 'restart', label: 'Restart' }] } });
    expect(usePluginConnections.getState().banners.k1.text).toBe('Inside shop-db-1');

    // conn.ssh: on the server it goes through, only for its own plugin.
    expect(await connectionSsh(ID, 'Docker', true, [session, 'docker ps'], consent)).toBe('ok');
    expect(ssh).toEqual([{ host: 'box.test', command: 'docker ps' }]);
    await expect(connectionSsh('other.plugin', 'Other', true, [session, 'id'], consent)).rejects.toThrow('does not go through a server');
    await expect(connectionSsh(ID, 'Docker', false, [session, 'id'], consent)).rejects.toThrow('needs "ssh"');

    // A button of the note: the plugin runs it, then the folder is listed again.
    const request2 = vi.fn(async () => ({ message: 'Restarted' }));
    await runBannerAction('k1', { id: 'restart', label: 'Restart' }, request2);
    expect(request2).toHaveBeenCalledWith(ID, 'connection_action', { session, action: 'restart' });

    // The same container again: its tab, no second connection.
    await openPluginConnection(ID, 'Docker', 'docker', 'c1', { title: 'shop-db-1 · container', options: { container: 'shop-db-1' } });
    expect(connects.length).toBe(1);

    noteDisconnected(session);
    expect(usePluginConnections.getState().banners.k1).toBeUndefined();
    await expect(connectionSsh(ID, 'Docker', true, [session, 'id'], consent)).rejects.toThrow('does not go through a server');
  });

  it('connects to the server again when its tab was closed, and never runs on a production one', async () => {
    await openPluginConnection(ID, 'Docker', 'docker', 'c1', { options: { container: 'web' } });
    const session = connects[0].options.fp_session;
    useConnectionStore.setState((s) => {
      const sessions = { ...s.sessions } as any;
      delete sessions.c1;
      return { sessions };
    });
    const back = vi.spyOn(useConnectionStore.getState(), 'connectInBackground').mockImplementation(async () => {
      useConnectionStore.setState((s) => ({ sessions: { ...s.sessions, c9: { info: { connection_id: 'c9', host: 'box.test', protocol: 'sftp', connected: true }, profileId: 'p1', request: { protocol: 'sftp', host: 'box.test', options: {} } } } as never }));
      return { connectionId: 'c9', opened: true };
    });
    await connectionSsh(ID, 'Docker', true, [session, 'uptime'], consent);
    expect(back).toHaveBeenCalled();
    expect(ssh.at(-1)).toEqual({ host: 'box.test', command: 'uptime' });

    await openPluginConnection(ID, 'Docker', 'docker', 'c2', { options: { container: 'web' } });
    const live = connects[1].options.fp_session;
    await expect(connectionSsh(ID, 'Docker', true, [live, 'id'], consent)).rejects.toThrow('production');
  });
});
