// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

import { getParentPath, joinPath } from './fileSystemStore';

describe('the folder above', () => {
  it.each([
    ['/', false, '/'],
    ['/home', false, '/'],
    ['/home/user/', false, '/home'],
    ['/var/www/site', false, '/var/www'],
    ['C:\\', true, 'C:\\'],
    ['C:\\Users', true, 'C:\\'],
    ['C:\\Users\\me\\', true, 'C:\\Users'],
    ['\\\\nas\\share', true, '\\\\nas\\share'],
    ['\\\\nas\\share\\photos', true, '\\\\nas\\share'],
  ])('%s → %s', (path, local, parent) => {
    expect(getParentPath(path, local)).toBe(parent);
  });
});

describe('a name in a folder', () => {
  it.each([
    ['/', 'a', false, '/a'],
    ['/var/www', 'a b', false, '/var/www/a b'],
    ['/var/www/', 'a', false, '/var/www/a'],
    ['C:\\', 'a', true, 'C:\\a'],
    ['C:\\Users', 'a', true, 'C:\\Users\\a'],
  ])('%s + %s', (dir, name, local, out) => {
    expect(joinPath(dir, name, local)).toBe(out);
  });
});
