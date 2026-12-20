import { describe, expect, it } from 'vitest';
import { binHome, binMatches, daysLeft, groupByDay, shortPath } from './binView';

const item = (name: string, deleted_at: number, original_path = `/home/u/www/${name}`) => ({ id: name, name, original_path, deleted_at, is_dir: false });

describe('the bin window', () => {
  it('shortens paths: ~ for home, the middle left out', () => {
    expect(binHome('/home/u253808308/.filepilot-bin')).toBe('/home/u253808308');
    expect(shortPath('/home/u/domains', '/home/u')).toBe('~/domains');
    expect(shortPath('/var/www', '/home/u')).toBe('/var/www');
    const long = shortPath('/home/u/domains/blanchedalmond-lyrebird-996446.hostingersite.com/public_html/assets', '/home/u', 40);
    expect(long.length).toBeLessThanOrEqual(40);
    expect(long.startsWith('~/domains')).toBe(true);
    expect(long.endsWith('…/assets')).toBe(true);
    // The real case: the site folder alone is long; both ends stay.
    const site = shortPath('/home/u253808308/domains/blanchedalmond-lyrebird-996446.hostingersite.com/public_html', '/home/u253808308');
    expect(site.startsWith('~/domains/…/')).toBe(true);
    expect(site.endsWith('public_html')).toBe(true);
    expect(site.length).toBeLessThanOrEqual(52);
  });

  it('counts the days left before erasing', () => {
    const now = 1_000_000;
    expect(daysLeft(now, 30, now)).toBe(30);
    expect(daysLeft(now - 29.5 * 86400, 30, now)).toBe(1);
    expect(daysLeft(now - 31 * 86400, 30, now)).toBe(0);
  });

  it('groups by day, newest first', () => {
    const now = new Date(2026, 11, 20, 15, 0);
    const t = now.getTime() / 1000;
    const groups = groupByDay([item('old', t - 10 * 86400), item('a', t - 3600), item('y', t - 86400), item('b', t - 60), item('w', t - 3 * 86400)], now);
    expect(groups.map((g) => g.label)).toEqual(['Today', 'Yesterday', 'Earlier this week', 'Older']);
    expect(groups[0].items.map((i) => i.name)).toEqual(['b', 'a']);
  });

  it('finds by name or where it came from', () => {
    const i = item('index.html', 0, '/home/u/domains/shop/index.html');
    expect(binMatches(i, 'INDEX')).toBe(true);
    expect(binMatches(i, 'shop')).toBe(true);
    expect(binMatches(i, 'blog')).toBe(false);
    expect(binMatches(i, '  ')).toBe(true);
  });
});
