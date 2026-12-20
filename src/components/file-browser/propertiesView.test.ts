import { describe, expect, it } from 'vitest';
import { kindLabel, octalOf, permissionWords } from './propertiesView';

describe('the Properties window', () => {
  it('reads permissions as a number and in words', () => {
    expect(octalOf('-rw-r--r--')).toBe('644');
    expect(octalOf('drwxr-xr-x')).toBe('755');
    expect(octalOf('-rw-------')).toBe('600');
    expect(octalOf('rwsr-xr-t')).toBe('755');
    expect(octalOf('0644')).toBeNull();
    expect(octalOf(undefined)).toBeNull();
    expect(permissionWords('-rw-r--r--')).toBe('Owner: read and write · Group: read · Others: read');
    expect(permissionWords('drwx------')).toBe('Owner: read, write and run · Group: nothing · Others: nothing');
  });

  it('names the kind of file', () => {
    expect(kindLabel('1783230188877_3474ca791f45.png', 'file')).toBe('PNG image');
    expect(kindLabel('index.php', 'file')).toBe('PHP file');
    expect(kindLabel('backup.tar.gz', 'file')).toBe('GZ archive');
    expect(kindLabel('Makefile', 'file')).toBe('File');
    expect(kindLabel('.htaccess', 'file')).toBe('File');
    expect(kindLabel('assets', 'directory')).toBe('Folder');
  });
});
