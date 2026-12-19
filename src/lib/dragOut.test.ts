// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve()) }));

import { invoke } from '@tauri-apps/api/core';
import { dragOutValue, setDragOutPort } from './dragOut';

describe('drag out', () => {
  it('offers nothing before the address is up', () => {
    setDragOutPort(null);
    expect(dragOutValue('c1', '/var/www/a.txt', 'a.txt')).toBeNull();
  });

  it('gives a DownloadURL with a fresh token, registered for that file', () => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Windows NT 10.0)', configurable: true });
    setDragOutPort(51234);
    const v = dragOutValue('c1', '/var/www/a:b.txt', 'a:b.txt')!;
    const m = /^application\/octet-stream:a_b\.txt:http:\/\/127\.0\.0\.1:51234\/([0-9a-f]{64})\/a_b\.txt$/.exec(v);
    expect(m).not.toBeNull();
    expect(invoke).toHaveBeenCalledWith('drag_out_register', { token: m![1], connectionId: 'c1', path: '/var/www/a:b.txt' });
    expect(dragOutValue('c1', '/x', 'x')).not.toContain(m![1]);
  });
});
