import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

import { describeUploads } from './pluginUploads';
import { useConnectionStore } from '../stores/connectionStore';
import { useTransferStore } from '../stores/transferStore';

describe('uploads as plugins hear of them', () => {
  it('give each file its connection, website and web address; folders marked; repeats once', () => {
    useConnectionStore.setState({
      profiles: [{ id: 'p1', name: 'Shop', host: 'shop', protocol: 'sftp', options: { ui_web_url: 'https://shop.example.com', ui_web_root: '/var/www/html' }, tags: [] }] as never,
      sessions: { c1: { info: { connection_id: 'c1', host: 'shop', protocol: 'sftp', connected: true }, profileId: 'p1' } } as never,
    });
    useTransferStore.setState({ reports: { t2: {} as never } });
    const files = describeUploads([
      { change: 'upload', transferId: 't1', connectionId: 'c1', path: '/var/www/html/css/a b.css' },
      { change: 'upload', transferId: 't2', connectionId: 'c1', path: '/var/www/html/img' },
      { change: 'upload', transferId: 't3', connectionId: 'c1', path: '/var/www/html/css/a b.css' },
      { change: 'upload', transferId: 't4', connectionId: 'c1', path: '/etc/x.conf' },
      { change: 'delete', connectionId: 'c1', path: '/var/www/html/old.css', isDir: false },
    ]);
    expect(files).toEqual([
      { name: 'a b.css', path: '/var/www/html/css/a b.css', isDir: false, url: 'https://shop.example.com/css/a%20b.css', connection: { id: 'p1', name: 'Shop', website: { url: 'https://shop.example.com', root: '/var/www/html' }, production: false } },
      { name: 'img', path: '/var/www/html/img', isDir: true, url: 'https://shop.example.com/img', connection: { id: 'p1', name: 'Shop', website: { url: 'https://shop.example.com', root: '/var/www/html' }, production: false } },
      { name: 'x.conf', path: '/etc/x.conf', isDir: false, url: null, connection: { id: 'p1', name: 'Shop', website: { url: 'https://shop.example.com', root: '/var/www/html' }, production: false } },
    ]);
  });
});

describe('every change as plugins hear of it (onChange)', () => {
  it('has the kind of change, and a rename its old path and address', async () => {
    const { describeChanges } = await import('./pluginUploads');
    const c = describeChanges([
      { change: 'delete', connectionId: 'c1', path: '/var/www/html/old.css', isDir: false },
      { change: 'rename', connectionId: 'c1', path: '/var/www/html/new.css', from: '/var/www/html/was.css' },
    ]);
    expect(c.map((x) => [x.change, x.url, x.fromUrl])).toEqual([
      ['delete', 'https://shop.example.com/old.css', undefined],
      ['rename', 'https://shop.example.com/new.css', 'https://shop.example.com/was.css'],
    ]);
  });
});
