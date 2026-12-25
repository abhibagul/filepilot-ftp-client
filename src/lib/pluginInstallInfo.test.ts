import { describe, expect, it } from 'vitest';
import {
  changesOf,
  cleanChanges,
  diffFeatures,
  diffPermissions,
  featureSentence,
  featuresFromAdds,
  featuresOfManifest,
  formatSize,
  groupFeatures,
  permissionReasons,
} from './pluginInstallInfo';

describe('what a plugin adds', () => {
  const manifest = {
    protocol: { scheme: 'dock', name: 'Docker container' },
    panels: [{ title: 'Docker' }],
    contributes: {
      steps: [{ title: 'Restart' }, { title: 'Pull' }],
      commands: [{ title: 'Clear cache' }, { title: 'Turn on', where: ['palette'] }],
      previews: [{ extensions: ['csv', 'tsv'] }],
    },
  };

  it('from a manifest, and from the older catalogue’s "adds" lines, alike', () => {
    const features = featuresOfManifest(manifest);
    expect(features).toEqual([
      { kind: 'protocol', title: 'Docker container' },
      { kind: 'step', title: 'Restart' },
      { kind: 'step', title: 'Pull' },
      { kind: 'panel', title: 'Docker' },
      { kind: 'command', title: 'Clear cache', where: ['file-menu'] },
      { kind: 'command', title: 'Turn on', where: ['palette'] },
      { kind: 'preview', title: '.csv, .tsv' },
    ]);
    const adds = ['Add Docker container connections', 'Workflow step “Restart”', 'Workflow step “Pull”', 'Panel “Docker”', '“Clear cache” in the right-click menu', '“Turn on” in the command palette', 'Previews of .csv, .tsv files'];
    expect(featuresFromAdds(adds)).toEqual(features);
    expect(featuresFromAdds(['Something new “X”'])).toEqual([{ kind: 'command', title: 'X' }]);
  });

  it('in groups, right-click apart from the palette, and as a sentence', () => {
    const groups = groupFeatures(featuresOfManifest(manifest));
    expect(groups.map((g) => [g.kind, g.items.length, g.label])).toEqual([
      ['step', 2, 'workflow steps'],
      ['panel', 1, 'panel'],
      ['menu', 1, 'right-click item'],
      ['command', 1, 'command'],
      ['protocol', 1, 'connection type'],
      ['preview', 1, 'file preview'],
    ]);
    expect(featureSentence(featuresOfManifest(manifest))).toBe('2 workflow steps, a panel, a right-click item, a command, a connection type and a file preview');
    expect(featureSentence([{ kind: 'step', title: 'A' }])).toBe('a workflow step');
    expect(featureSentence([])).toBe('');
  });

  it('what an update adds and takes away', () => {
    const before = featuresOfManifest(manifest);
    const after = [...before.filter((f) => f.title !== 'Pull'), { kind: 'step' as const, title: 'Prune' }];
    expect(diffFeatures(before, after)).toEqual({ added: [{ kind: 'step', title: 'Prune' }], removed: [{ kind: 'step', title: 'Pull' }] });
    expect(diffFeatures(before, before)).toEqual({ added: [], removed: [] });
  });
});

describe('permissions', () => {
  it('new ones, those it had, and its reasons only for those it asks for', () => {
    expect(diffPermissions(['network'], ['network', 'ssh', 'nonsense'])).toEqual({ added: ['ssh'], kept: ['network'] });
    expect(diffPermissions(undefined, [])).toEqual({ added: [], kept: [] });
    expect(permissionReasons({ ssh: ' To run docker. ', proxy: 'Not asked for', network: '', git: 7 }, ['ssh', 'network', 'git'])).toEqual({ ssh: 'To run docker.' });
    expect(permissionReasons({ ssh: 'x'.repeat(500) }, ['ssh']).ssh).toHaveLength(200);
    expect(permissionReasons(null, ['ssh'])).toEqual({});
  });
});

describe('what changed', () => {
  const LOG = '# Changes\r\n\r\n## 1.1.0\r\n\r\n- **A new look**, in purple: one `Connect` button.\r\n- **Safer** (a review):\r\n  - nested, left out\r\n- A fix, see [the guide](https://x).\r\n  It goes on.\r\n\r\n## 1.0.10\r\n\r\n- Not this.\r\n\r\n## 1.0.1\r\n\r\n- Older.\r\n';

  it('the version’s own points from a changelog, as the catalogue writes them', () => {
    expect(changesOf(LOG, '1.1.0')).toEqual([
      { title: 'A new look', text: 'In purple: one Connect button.' },
      { title: 'Safer', text: '(a review):' },
      { title: '', text: 'A fix, see the guide. It goes on.' },
    ]);
    expect(changesOf(LOG, '1.0.1')).toEqual([{ title: '', text: 'Older.' }]);
    expect(changesOf(LOG, '2.0.0')).toEqual([]);
    expect(changesOf(null, '1.0.0')).toEqual([]);
    const long = changesOf(`## 1.0.0\n- ${'word '.repeat(80)}`, '1.0.0')[0].text;
    expect(long.length).toBeLessThanOrEqual(220);
    expect(long.endsWith('…')).toBe(true);
  });

  it('the catalogue’s changes, cleaned', () => {
    expect(cleanChanges([{ title: 'A', text: 'b' }, { title: 3 }, null, { text: 'x'.repeat(300) }, ...Array(9).fill({ text: 'y' })])).toEqual([
      { title: 'A', text: 'b' },
      { title: '', text: 'x'.repeat(240) },
      { title: '', text: 'y' },
      { title: '', text: 'y' },
    ]);
    expect(cleanChanges('no')).toEqual([]);
  });

  it('sizes', () => {
    expect(formatSize(35817)).toBe('35 KB');
    expect(formatSize(200)).toBe('1 KB');
    expect(formatSize(2.5 * 1024 * 1024)).toBe('2.5 MB');
    expect(formatSize(undefined)).toBe('');
  });
});
