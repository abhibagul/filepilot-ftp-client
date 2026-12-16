// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { ConnectionProfile } from '../types/connection';
import { isFavorite, startRemoteFolder, webUrlFor, withFavorite, withOption } from './connectionMeta';
import { isPasswordRejected, needsPassword } from './profilePassword';

const profile = (over: Partial<ConnectionProfile> = {}): ConnectionProfile => ({
  id: 'p1',
  name: 'Site',
  protocol: 'sftp',
  host: 'example.com',
  username: 'me',
  options: {},
  tags: [],
  ...over,
});

describe('web URL', () => {
  const p = profile({ options: { ui_web_url: 'https://example.com/', ui_web_root: '/var/www/html' } });
  it('maps files under the served folder', () => {
    expect(webUrlFor(p, '/var/www/html/img/a b.png')).toBe('https://example.com/img/a%20b.png');
    expect(webUrlFor(p, '/var/www/html')).toBe('https://example.com/');
  });
  it('ignores files outside it, and sites without an address', () => {
    expect(webUrlFor(p, '/var/www/htmlx/a.png')).toBeNull();
    expect(webUrlFor(p, '/etc/passwd')).toBeNull();
    expect(webUrlFor(profile(), '/a')).toBeNull();
    expect(webUrlFor(profile({ options: { ui_web_url: 'example.com' } }), '/a')).toBeNull();
  });
  it('serves the whole server without a folder', () => {
    expect(webUrlFor(profile({ options: { ui_web_url: 'http://x.test' } }), '/docs/index.html')).toBe('http://x.test/docs/index.html');
  });
});

describe('profile settings', () => {
  it('toggles favourite and options', () => {
    const fav = withFavorite(profile({ tags: ['imported:filezilla'] }), true);
    expect(isFavorite(fav)).toBe(true);
    expect(fav.tags).toContain('imported:filezilla');
    expect(isFavorite(withFavorite(fav, false))).toBe(false);
    expect(withOption(profile({ options: { ui_color: 'red' } }), 'ui_color', undefined).options).toEqual({});
  });

  it('chooses the start folder', () => {
    localStorage.setItem('filepilot_last_folders', JSON.stringify({ p1: '/last' }));
    expect(startRemoteFolder(profile({ options: { ui_start_remote: '/www' } }))).toBe('/www');
    expect(startRemoteFolder(profile({ options: { ui_start_remote: '/www', ui_open_last: 'true' } }))).toBe('/last');
    expect(startRemoteFolder(profile({ options: { ui_open_last: 'true' } }), '/bookmark')).toBe('/bookmark');
    expect(startRemoteFolder(profile())).toBeUndefined();
  });
});

describe('password prompt', () => {
  it('asks only when a password login has no saved password', () => {
    expect(needsPassword(profile())).toBe(true);
    expect(needsPassword(profile({ credential_id: 'p1' }))).toBe(false);
    expect(needsPassword(profile({ options: { private_key_path: '/k' } }))).toBe(false);
    expect(needsPassword(profile({ protocol: 'ftp', username: 'anonymous' }))).toBe(false);
    expect(needsPassword(profile({ protocol: 's3' }))).toBe(false);
  });

  it('recognises rejected passwords but not key or network errors', () => {
    expect(isPasswordRejected('Authentication failed: FTP login: 530 Login incorrect.')).toBe(true);
    expect(isPasswordRejected('Authentication failed: Password authentication rejected')).toBe(true);
    expect(isPasswordRejected('Authentication failed: Parse key: invalid format')).toBe(false);
    expect(isPasswordRejected('Connection failed: connection refused')).toBe(false);
  });
});
