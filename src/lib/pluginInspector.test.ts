import { beforeEach, describe, expect, it } from 'vitest';
import { describeArgs, markDeveloping, requestKind, timed, useInspector } from './pluginInspector';

beforeEach(() => {
  useInspector.setState({ entries: {}, open: {}, paused: {} });
  markDeveloping('p', false);
});

describe('the inspector', () => {
  it('records only plugins being developed or inspected, and not while paused', async () => {
    await timed('p', 'call', 'getSetting', ['token'], async () => 'x');
    expect(useInspector.getState().entries.p).toBeUndefined();
    useInspector.setState({ open: { p: 1 } });
    await timed('p', 'call', 'getSetting', ['token'], async () => 'x');
    useInspector.getState().setPaused('p', true);
    await timed('p', 'call', 'getSetting', ['token'], async () => 'x');
    expect(useInspector.getState().entries.p).toHaveLength(1);
    useInspector.getState().setPaused('p', false);
    markDeveloping('q', true);
    await timed('q', 'call', 'notify', ['hi'], async () => null);
    expect(useInspector.getState().entries.q).toHaveLength(1);
  });

  it('keeps each call’s time, answer or error, and where it came from; secrets never show', async () => {
    useInspector.setState({ open: { p: 1 } });
    await timed('p', 'call', 'getSecret', ['pw-1'], async () => 'hunter2', ['open  line 12']);
    await timed('p', 'call', 'saveSecret', ['pw-1', 'hunter2'], async () => null);
    await expect(timed('p', 'ctx', 'ctx.readFile', ['/etc/passwd'], async () => Promise.reject(new Error('may only read the files it was given')))).rejects.toThrow();
    const [get, save, read] = useInspector.getState().entries.p;
    expect(get).toMatchObject({ name: 'getSecret', ok: true, result: '••••', where: ['open  line 12'] });
    expect(JSON.stringify(save)).not.toContain('hunter2');
    expect(read).toMatchObject({ kind: 'ctx', ok: false, error: 'may only read the files it was given' });
    expect(typeof read.ms).toBe('number');
  });

  it('describes bytes and long text briefly, and sorts requests by kind', () => {
    expect(describeArgs('netWrite', ['n1', new Uint8Array(2048)])).toBe('["n1","‹2,048 bytes›"]');
    expect(describeArgs('x', ['a'.repeat(400)])).toContain('… (400 characters)');
    expect(requestKind('panel_render')).toBe('panel');
    expect(requestKind('step_run')).toBe('step');
    expect(requestKind('app_event')).toBe('event');
    expect(requestKind('list_dir')).toBe('connection');
  });

  it('keeps the last 500', async () => {
    useInspector.setState({ open: { p: 1 } });
    for (let i = 0; i < 520; i++) await timed('p', 'call', 'log', [i], async () => null);
    const list = useInspector.getState().entries.p;
    expect(list).toHaveLength(500);
    expect(list[0].summary).toBe('20');
  });
});
