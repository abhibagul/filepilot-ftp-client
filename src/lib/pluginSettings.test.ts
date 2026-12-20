import { describe, expect, it, vi } from 'vitest';

const calls: [string, Record<string, unknown>][] = [];
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    calls.push([cmd, args]);
    if (cmd === 'get_plugin_secret') return 'tok-123';
    if (cmd === 'get_setting') return args.key === 'plugin:p1:zone' ? 'z9' : null;
    return null;
  }),
}));

import { cleanCheck, missingSettings, normalizeSetting, readSetting, writeSetting } from './pluginSettings';

describe('plugin settings as declared', () => {
  it('keep what is safe and useful', () => {
    const s = normalizeSetting('p1', {
      key: 'token',
      label: 'API token',
      type: 'password',
      help: 'From the dashboard',
      link: { label: 'Create one', url: 'https://dash.example.com/tokens' },
      required: true,
      group: 'Account',
    })!;
    expect(s).toMatchObject({ pluginId: 'p1', key: 'token', type: 'password', required: true, group: 'Account', link: { label: 'Create one' } });
  });

  it('refuse bad keys and plain-http links, and turn unknown types into text', () => {
    expect(normalizeSetting('p1', { key: 'a b', label: 'X' })).toBeNull();
    expect(normalizeSetting('p1', { key: '', label: 'X' })).toBeNull();
    const s = normalizeSetting('p1', { key: 'k', type: 'magic', link: { label: 'L', url: 'http://example.com' } })!;
    expect(s.type).toBe('text');
    expect(s.link).toBeUndefined();
    expect(s.label).toBe('k');
  });

  it('clean choices of a select', () => {
    const s = normalizeSetting('p1', { key: 'size', type: 'select', options: ['S', { value: 'm', label: 'Medium' }, { value: '' }, null] })!;
    expect(s.options).toEqual([
      { value: 'S', label: 'S' },
      { value: 'm', label: 'Medium' },
    ]);
  });
});

describe('where plugin settings are kept', () => {
  it('keeps secrets in the keychain and the rest in the settings database', async () => {
    calls.length = 0;
    expect(await readSetting('p1', 'token', 'password')).toBe('tok-123');
    expect(await readSetting('p1', 'zone', 'text')).toBe('z9');
    await writeSetting('p1', 'token', 'new', 'password');
    await writeSetting('p1', 'zone', 'z1', 'text');
    expect(calls.map((c) => c[0])).toEqual(['get_plugin_secret', 'get_setting', 'set_plugin_secret', 'save_setting']);
    expect(calls[2][1]).toEqual({ pluginId: 'p1', key: 'token', value: 'new' });
    expect(calls[3][1]).toEqual({ key: 'plugin:p1:zone', value: 'z1' });
  });

  it('lists required settings still empty', async () => {
    const req = (key: string, type = 'text') => normalizeSetting('p1', { key, label: key.toUpperCase(), type, required: true })!;
    expect(await missingSettings([req('zone'), req('site'), req('token', 'password'), normalizeSetting('p1', { key: 'other', label: 'Other' })!])).toEqual(['SITE']);
  });
});

describe('the Test result', () => {
  it('is cleaned: text is success, ok:false fails, details are kept', () => {
    expect(cleanCheck('Connected as Jane')).toEqual({ ok: true, message: 'Connected as Jane', details: [] });
    expect(cleanCheck({ ok: false, message: 'Token refused', details: ['401', 2] })).toEqual({ ok: false, message: 'Token refused', details: ['401', '2'] });
    expect(cleanCheck({}).ok).toBe(true);
  });
});
