import { describe, expect, it, vi } from 'vitest';

vi.mock('./tauri-api', () => ({ getSetting: vi.fn(async () => null), saveSetting: vi.fn(async () => {}) }));

import { askProblems, cleanAskForm, cleanOutcome, endRun, finalValues, isRich, reportProgress, runStopped, startRun, startValues, usePluginUi } from './pluginUi';

const form = cleanAskForm({
  title: 'Resize pictures',
  submit: 'Resize',
  remember: 'resize',
  fields: [
    { key: 'width', label: 'Width', type: 'number', default: 1600, min: 16, max: 10000, required: true },
    { key: 'format', label: 'Save as', type: 'select', options: ['webp', { value: 'jpeg', label: 'JPEG' }], default: 'webp' },
    { key: 'keep', label: 'Keep metadata', type: 'toggle' },
    { key: 'width', label: 'Twice', type: 'text' },
    { key: 'bad key', label: 'Bad' },
  ],
});

describe('questions plugins ask', () => {
  it('keep known fields once, with their kinds', () => {
    expect(form.fields.map((f) => `${f.key}:${f.type}`)).toEqual(['width:number', 'format:select', 'keep:toggle']);
    expect(form.submit).toBe('Resize');
    expect(cleanAskForm({}).title).toBe('Before it starts');
  });

  it('start from what was chosen last time, if it still fits', () => {
    expect(startValues(form, null)).toEqual({ width: 1600, format: 'webp', keep: false });
    expect(startValues(form, { width: 800, format: 'jpeg', keep: true })).toEqual({ width: 800, format: 'jpeg', keep: true });
    // A choice the list no longer has, or a wrong kind: the default.
    expect(startValues(form, { width: 'big', format: 'gif' })).toEqual({ width: 1600, format: 'webp', keep: false });
  });

  it('say what is wrong, and give numbers and toggles their kinds', () => {
    expect(askProblems(form, { width: '', format: 'webp', keep: false })).toEqual({ width: 'Needed' });
    expect(askProblems(form, { width: '5', format: 'webp', keep: false })).toEqual({ width: 'At least 16' });
    expect(askProblems(form, { width: '800', format: 'webp', keep: false })).toEqual({});
    expect(finalValues(form, { width: '800', format: 'jpeg', keep: 1 as unknown as boolean })).toEqual({ width: 800, format: 'jpeg', keep: true });
  });
});

describe('results plugins report', () => {
  it('are cleaned: unknown statuses dropped, links https only', () => {
    const o = cleanOutcome({
      title: 'Pictures resized',
      status: 'great',
      stats: [{ label: 'Pictures', value: 12 }],
      details: ['a.jpg', { text: 'b.png', status: 'error' }],
      link: { label: 'Open', url: 'http://example.com' },
    });
    expect(o).toEqual({ title: 'Pictures resized', message: undefined, status: undefined, stats: [{ label: 'Pictures', value: '12' }], details: [{ text: 'a.jpg' }, { text: 'b.png', status: 'error' }], link: undefined });
    expect(isRich(o)).toBe(true);
    expect(isRich(cleanOutcome('Done'))).toBe(false);
    expect(cleanOutcome({ message: 'x', link: { url: 'https://example.com' } }).link).toEqual({ label: 'Open', url: 'https://example.com' });
  });
});

describe('progress and Stop', () => {
  it('tracks progress until Stop, then tells the plugin to stop', () => {
    startRun({ id: 'r1', pluginId: 'p', pluginName: 'P', title: 'Resize' });
    expect(reportProgress('r1', 3, 10, 'photo.jpg')).toBe(true);
    expect(usePluginUi.getState().runs[0]).toMatchObject({ done: 3, total: 10, text: 'photo.jpg' });
    usePluginUi.getState().stopRun('r1');
    expect(runStopped('r1')).toBe(true);
    expect(reportProgress('r1', 4, 10, 'next.jpg')).toBe(false);
    endRun('r1');
    expect(usePluginUi.getState().runs).toEqual([]);
  });
});
