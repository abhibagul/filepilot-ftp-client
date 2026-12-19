import { describe, expect, it } from 'vitest';
import { linkPath, relativeTarget } from './links';

describe('links', () => {
  it('points relative to the link folder', () => {
    expect(relativeTarget('/var/www/current', '/var/www/releases/42')).toBe('releases/42');
    expect(relativeTarget('/var/www/html/uploads', '/srv/shared/uploads')).toBe('../../../srv/shared/uploads');
    expect(relativeTarget('/home/u/site/a-link', '/home/u/site')).toBe('.');
    expect(relativeTarget('/home/u/a/b/link', '/home/u/a')).toBe('..');
  });

  it('puts a bare name in the folder and keeps full paths', () => {
    expect(linkPath('current', '/var/www', false)).toBe('/var/www/current');
    expect(linkPath(' /srv/x ', '/var/www', false)).toBe('/srv/x');
    expect(linkPath('D:\\links\\a', 'C:\\Users', true)).toBe('D:\\links\\a');
  });
});
