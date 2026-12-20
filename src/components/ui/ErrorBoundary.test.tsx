// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));

import { ErrorBoundary } from './ErrorBoundary';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let broken = true;
function Page() {
  if (broken) throw new Error('bad listing');
  return <p>files</p>;
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  broken = true;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe('a page that fails to draw', () => {
  it('says so in its place, and comes back with Try again', async () => {
    await act(async () => root.render(<div><nav>tabs</nav><ErrorBoundary what="This tab"><Page /></ErrorBoundary></div>));
    expect(host.textContent).toContain('tabs');
    expect(host.textContent).toContain('This tab could not be shown');
    expect(host.textContent).toContain('bad listing');
    broken = false;
    const retry = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!;
    await act(async () => retry.click());
    expect(host.textContent).toContain('files');
  });

  it('tries again when another tab comes to the front', async () => {
    await act(async () => root.render(<ErrorBoundary what="This tab" resetKey="a"><Page /></ErrorBoundary>));
    broken = false;
    await act(async () => root.render(<ErrorBoundary what="This tab" resetKey="b"><Page /></ErrorBoundary>));
    expect(host.textContent).toBe('files');
  });
});
