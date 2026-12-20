import { describe, expect, it } from 'vitest';
import { describe as words, folderLocksOwnerOut, has, modeOf, toggle } from './permissionsView';

describe('permission modes', () => {
  it('reads listings and numbers', () => {
    expect(modeOf('drwxr-xr-x', true)).toBe('755');
    expect(modeOf('-rw-r-----', false)).toBe('640');
    expect(modeOf('-rwsr-xr-x', false)).toBe('755');
    expect(modeOf('0644', false)).toBe('644');
    expect(modeOf(null, true)).toBe('755');
    expect(modeOf('', false)).toBe('644');
  });

  it('turns single permissions on and off', () => {
    expect(toggle('644', 'group', 'write')).toBe('664');
    expect(toggle('664', 'group', 'write')).toBe('644');
    expect(has('750', 'group', 'run')).toBe(true);
    expect(has('750', 'others', 'read')).toBe(false);
  });

  it('says it in words, open for folders and run for files', () => {
    expect(words('750', true)).toBe('Owner: read, change and open · Group: read and open · Everyone: nothing');
    expect(words('644', false)).toBe('Owner: read and change · Group: read · Everyone: read');
  });

  it('notices a folder its owner could not open', () => {
    expect(folderLocksOwnerOut('644')).toBe(true);
    expect(folderLocksOwnerOut('755')).toBe(false);
  });
});
