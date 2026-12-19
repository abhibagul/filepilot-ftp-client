import { describe, expect, it } from 'vitest';
import { matchingProfile, parseServerUrl } from './serverUrl';
import type { ConnectionProfile } from '../types/connection';

describe('server links', () => {
  it('reads the usual links', () => {
    expect(parseServerUrl('sftp://deploy@example.com:2222/var/www/html')).toEqual({
      mode: 'sftp', ftpsMode: undefined, host: 'example.com', port: 2222, username: 'deploy', password: undefined, path: '/var/www/html',
    });
    expect(parseServerUrl('ftp://example.com')).toMatchObject({ mode: 'ftp', port: 21, host: 'example.com' });
    expect(parseServerUrl('ftps://h')).toMatchObject({ mode: 'ftps', ftpsMode: 'implicit', port: 990 });
    expect(parseServerUrl('ftpes://h')).toMatchObject({ mode: 'ftps', ftpsMode: 'explicit', port: 21 });
    expect(parseServerUrl('ssh://root@[2001:db8::1]:22/')).toMatchObject({ mode: 'sftp', host: '2001:db8::1', username: 'root', path: undefined });
  });

  it('decodes names, passwords and folders', () => {
    const u = parseServerUrl('ftp://me%40site.com:p%3Ass@ftp.site.com/My%20Files')!;
    expect([u.username, u.password, u.path]).toEqual(['me@site.com', 'p:ss', '/My Files']);
    // WinSCP's host key part is not part of the user name.
    expect(parseServerUrl('sftp://bob;fingerprint=ssh-ed25519-abc@h/')!.username).toBe('bob');
  });

  it('ignores what is not a server link', () => {
    expect(parseServerUrl('example.com')).toBeNull();
    expect(parseServerUrl('https://example.com')).toBeNull();
    expect(parseServerUrl('sftp://h:99999')).toBeNull();
  });

  it('finds the saved connection for a link', () => {
    const p = (id: string, extra: Partial<ConnectionProfile>): ConnectionProfile => ({ id, name: id, protocol: 'sftp', host: 'h', options: {}, tags: [], ...extra });
    const profiles = [p('ftp', { protocol: 'ftp' }), p('other-user', { username: 'alice' }), p('bob', { username: 'bob', port: 22 })];
    expect(matchingProfile(parseServerUrl('sftp://bob@H/')!, profiles)?.id).toBe('bob');
    expect(matchingProfile(parseServerUrl('sftp://bob@h:2222/')!, profiles)).toBeUndefined();
    expect(matchingProfile(parseServerUrl('ftp://h/')!, profiles)?.id).toBe('ftp');
  });
});
