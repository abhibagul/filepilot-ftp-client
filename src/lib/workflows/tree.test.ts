import { describe, expect, it, vi } from 'vitest';
vi.mock('../tauri-api', () => ({}));
vi.mock('../notifications', () => ({ notifyDesktop: vi.fn() }));
vi.mock('../../stores/transferStore', () => ({ waitForTransfer: vi.fn(), useTransferStore: { getState: () => ({ reports: {} }) } }));

import { duplicateStep, findStep, insertStep, isInside, moveStepBy, moveStepTo, removeStep, updateStep } from './tree';
import { workflowToCode } from './codegen';
import type { Step, Workflow } from './types';

const s = (id: string, kind = 'log', children?: Step[], elseChildren?: Step[]): Step => ({
  id,
  kind,
  params: { message: id },
  enabled: true,
  onError: 'stop',
  children,
  elseChildren,
});
const ids = (steps: Step[]): string[] =>
  steps.flatMap((x) => [x.id, ...(x.children ? [`[${ids(x.children).join(',')}]`] : []), ...(x.elseChildren?.length ? [`else[${ids(x.elseChildren).join(',')}]`] : [])]);

const tree = () => [s('a'), s('loop', 'for-each', [s('b'), s('c')]), s('cond', 'if', [s('d')], [s('e')]), s('f')];

describe('editing steps', () => {
  it('finds steps and what they are inside', () => {
    const found = findStep(tree(), 'e')!;
    expect(found.parent?.id).toBe('cond');
    expect(found.branch).toBe('elseChildren');
    expect(found.ancestors.map((a) => a.id)).toEqual(['cond']);
  });

  it('inserts, removes and changes steps anywhere', () => {
    let t = insertStep(tree(), { parentId: 'loop', branch: 'children', index: 1 }, s('x'));
    expect(ids(t)).toEqual(['a', 'loop', '[b,x,c]', 'cond', '[d]', 'else[e]', 'f']);
    t = removeStep(t, 'b');
    expect(ids(t)).toEqual(['a', 'loop', '[x,c]', 'cond', '[d]', 'else[e]', 'f']);
    t = updateStep(t, 'e', (x) => ({ ...x, enabled: false }));
    expect(findStep(t, 'e')!.step.enabled).toBe(false);
  });

  it('moves a step up and down, and out of its container at the ends', () => {
    expect(ids(moveStepBy(tree(), 'c', -1))).toEqual(['a', 'loop', '[c,b]', 'cond', '[d]', 'else[e]', 'f']);
    expect(ids(moveStepBy(tree(), 'b', -1))).toEqual(['a', 'b', 'loop', '[c]', 'cond', '[d]', 'else[e]', 'f']);
    expect(ids(moveStepBy(tree(), 'c', 1))).toEqual(['a', 'loop', '[b]', 'c', 'cond', '[d]', 'else[e]', 'f']);
    expect(ids(moveStepBy(tree(), 'a', -1))).toEqual(ids(tree()));
  });

  it('moves to a slot, counting the slot before the move', () => {
    expect(ids(moveStepTo(tree(), 'a', { parentId: null, branch: 'children', index: 3 }))).toEqual(['loop', '[b,c]', 'cond', '[d]', 'else[e]', 'a', 'f']);
    expect(ids(moveStepTo(tree(), 'f', { parentId: 'cond', branch: 'elseChildren', index: 0 }))).toEqual(['a', 'loop', '[b,c]', 'cond', '[d]', 'else[f,e]']);
  });

  it('never moves a step into itself', () => {
    expect(isInside(tree(), 'b', 'loop')).toBe(true);
    expect(ids(moveStepTo(tree(), 'loop', { parentId: 'loop', branch: 'children', index: 0 }))).toEqual(ids(tree()));
  });

  it('duplicates with new ids, also inside', () => {
    let n = 0;
    const { steps, copy } = duplicateStep(tree(), 'loop', () => `n${++n}`);
    expect(ids(steps)).toEqual(['a', 'loop', '[b,c]', 'n1', '[n2,n3]', 'cond', '[d]', 'else[e]', 'f']);
    expect(copy?.id).toBe('n1');
  });
});

describe('show as code', () => {
  it('writes the blocks as an fp script with names and tokens', () => {
    const wf: Workflow = {
      id: 'w',
      name: 'Nightly',
      enabled: true,
      trigger: { type: 'manual' },
      mode: 'blocks',
      steps: [
        { ...s('1', 'mkdir'), params: { folder: { connection: 'p1', path: '/backups/{date}' } } },
        {
          ...s('2', 'for-each', [{ ...s('3', 'delete'), params: { target: { connection: 'item', path: '{item.path}' } } }]),
          params: { in: { connection: 'local', path: 'C:/logs' }, pattern: '*.log', olderThanDays: 30 },
        },
        { ...s('4', 'webhook'), params: { url: 'https://hooks.slack.com/x', message: '{workflow} done' }, onError: 'continue' },
      ],
      createdAt: '',
      updatedAt: '',
    };
    const code = workflowToCode(wf, (id) => (id === 'p1' ? 'Shop server' : id));
    expect(code).toContain("await fp.mkdir(\"Shop server\", `/backups/${fill('date')}`);");
    expect(code).toContain('for (const f of await fp.find(null, "C:/logs", {"pattern":"*.log","olderThanDays":30})) {');
    expect(code).toContain('  await fp.delete(v.item.connection, `${v.item.path ?? \'\'}`);');
    expect(code).toContain('  await fp.notify("https://hooks.slack.com/x", `${v.workflow ?? \'\'} done`);');
    expect(code).toContain('  previousFailed = true;');
    // It is valid JavaScript (inside the async function scripts run in).
    expect(() => new Function(`return (async function (fp) {\n${code}\n});`)).not.toThrow();
  });
});
