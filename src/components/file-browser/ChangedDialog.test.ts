import { describe, expect, it } from 'vitest';
import { below, timeSetBack } from './ChangedDialog';

describe('find what changed', () => {
  it('flags files whose date was set back', () => {
    const now = '2026-12-19T10:00:00Z';
    expect(timeSetBack({ path: '/a', size: 1, modified: '2026-12-10T10:00:00Z', changed: now })).toBe(true);
    expect(timeSetBack({ path: '/a', size: 1, modified: '2026-12-19T09:00:00Z', changed: now })).toBe(false);
    // Walked folders have no change time: nothing to compare.
    expect(timeSetBack({ path: '/a', size: 1, modified: '2026-12-10T10:00:00Z', changed: null })).toBe(false);
  });

  it('shows paths below the folder searched', () => {
    expect(below('/var/www', '/var/www/wp-content/x.php')).toBe('wp-content/x.php');
    expect(below('/var/www/', '/var/www/a')).toBe('a');
    expect(below('C:\\site', 'C:\\site\\css\\a.css')).toBe('css\\a.css');
    expect(below('/var/www', '/var/wwwx/a')).toBe('/var/wwwx/a');
  });
});
