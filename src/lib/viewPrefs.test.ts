// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { loadViewPrefs, shownColumns, fitColumns, typeLabel, useViewPrefs, isDotfile, clampWidth, MIN_NAME_WIDTH } from './viewPrefs';
import { cellText, compareBy } from '../components/file-browser/columns';
import type { RemoteEntry } from '../types/file';

const file = (name: string, extra: Partial<RemoteEntry> = {}): RemoteEntry => ({ name, path: `/${name}`, entry_type: 'file', ...extra });

describe('view settings', () => {
  beforeEach(() => {
    localStorage.clear();
    useViewPrefs.setState(loadViewPrefs(null));
  });

  it('reads saved settings and survives junk', () => {
    expect(loadViewPrefs('not json').columns.remote).toEqual(['size', 'modified', 'perms']);
    const v = loadViewPrefs(JSON.stringify({ hideDotfiles: ['p:1', 3], columns: { remote: ['owner', 'bogus', 'size'] }, widths: { remote: { size: 120 } } }));
    expect(v.hideDotfiles).toEqual(['p:1']);
    // Known columns only, in the fixed order.
    expect(v.columns.remote).toEqual(['size', 'owner']);
    expect(v.columns.local).toEqual(['size', 'modified', 'perms']);
    expect(v.widths.remote.size).toBe(120);
  });

  it('remembers hidden files per connection and saves', () => {
    const s = useViewPrefs.getState();
    expect(s.showsDotfiles('p:1')).toBe(true);
    s.setShowDotfiles('p:1', false);
    expect(useViewPrefs.getState().showsDotfiles('p:1')).toBe(false);
    expect(useViewPrefs.getState().showsDotfiles('local')).toBe(true);
    expect(JSON.parse(localStorage.getItem('filepilot_view_prefs')!).hideDotfiles).toEqual(['p:1']);
    useViewPrefs.getState().setShowDotfiles('p:1', true);
    expect(useViewPrefs.getState().hideDotfiles).toEqual([]);
  });

  it('toggles, sizes and resets columns', () => {
    const s = useViewPrefs.getState();
    s.toggleColumn('remote', 'owner');
    s.toggleColumn('remote', 'type');
    expect(useViewPrefs.getState().columns.remote).toEqual(['type', 'size', 'modified', 'perms', 'owner']);
    s.toggleColumn('remote', 'modified');
    expect(useViewPrefs.getState().columns.remote).not.toContain('modified');
    s.setWidth('remote', 'size', 5);
    expect(useViewPrefs.getState().widths.remote.size).toBe(48);
    expect(clampWidth(9999)).toBe(400);
    s.resetColumns('remote');
    expect(useViewPrefs.getState().columns.remote).toEqual(['size', 'modified', 'perms']);
    expect(useViewPrefs.getState().widths.remote).toEqual({});
    // The other pane is left alone.
    expect(useViewPrefs.getState().columns.local).toEqual(['size', 'modified', 'perms']);
  });

  it('leaves Unix columns out for the Windows disk', () => {
    const ids = (unix: boolean) => shownColumns(['size', 'perms', 'owner'], { owner: 150 }, unix).map((c) => `${c.id}:${c.width}`);
    expect(ids(true)).toEqual(['size:80', 'perms:88', 'owner:150']);
    expect(ids(false)).toEqual(['size:80']);
  });

  it('labels types, spots dotfiles and shows owner names', () => {
    expect(typeLabel(file('index.php'))).toBe('PHP');
    expect(typeLabel(file('.htaccess'))).toBe('File');
    expect(typeLabel(file('README'))).toBe('File');
    expect(typeLabel({ ...file('css'), entry_type: 'directory' })).toBe('Folder');
    expect([isDotfile('.env'), isDotfile('..'), isDotfile('a.txt')]).toEqual([true, false, false]);
    const names = { users: { '33': 'www-data' }, groups: { '33': 'www' } };
    expect(cellText('owner', file('a', { owner: '33', group: '33' }), names)).toBe('www-data');
    expect(cellText('group', file('a', { owner: '33', group: '33' }), names)).toBe('www');
    expect(cellText('owner', file('a', { owner: '1000' }), names)).toBe('1000');
    expect(cellText('owner', file('a'))).toBe('—');
    const sorted = [file('b.php'), file('a.css'), file('c.js')].sort((x, y) => compareBy('type', x, y));
    expect(sorted.map((f) => f.name)).toEqual(['a.css', 'c.js', 'b.php']);
  });

  it('leaves out columns in a narrow pane so the name keeps its room', () => {
    const all = shownColumns(['type', 'size', 'modified', 'perms', 'owner', 'group'], {}, true);
    const ids = (w: number) => fitColumns(all, w).map((c) => c.id);
    expect(ids(1400)).toEqual(['type', 'size', 'modified', 'perms', 'owner', 'group']);
    // A 1024 px window: the right pane is about 375 px.
    expect(ids(375)).toEqual(['size']);
    expect(ids(480)).toEqual(['size', 'modified']);
    expect(ids(520)).toEqual(['type', 'size', 'modified']);
    // Whatever is kept leaves the name its room.
    for (const w of [300, 375, 450, 600, 800]) {
      const used = fitColumns(all, w).reduce((n, c) => n + c.width + 8, 0) + 48;
      expect(w - used >= MIN_NAME_WIDTH || fitColumns(all, w).length === 0).toBe(true);
    }
    // Not measured yet: all of them.
    expect(fitColumns(all, 0)).toHaveLength(6);
  });
});
