// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

// The plugin's side: render() and onAction, as the store would send them.
const sent: string[] = [];
let finishRun: (() => void) | null = null;
// (In a wrapper: the test DOM's parser drops the first element of a fragment the sanitizer is given.)
const html = () => `<div class="fp-row"><button data-action="run">Run</button><button data-action="stop" data-while-busy>Stop</button><button data-action="other">Other</button><span data-tip="Explained">i</span><select name="db" data-action="db"><option>0</option><option>3</option></select><label><input type="radio" name="how" value="host" data-action="how">Host</label></div>`;
vi.mock('../../stores/pluginStore', () => {
  const state = { registeredPanels: [{ pluginId: 'p', id: 'sql', title: 'SQL' }], registeredFolderViews: [], panelRevisions: {}, plugins: [] };
  (globalThis as unknown as { panelState: typeof state }).panelState = state;
  return {
    usePluginStore: (sel: (s: typeof state) => unknown) => sel(state),
    renderPluginPanel: vi.fn(async () => html()),
    sendPluginPanelAction: vi.fn(async (_p: string, _id: string, action: string) => {
      sent.push(action);
      // "run" waits, like a long query; the others answer at once.
      if (action === 'run') await new Promise<void>((r) => (finishRun = r));
      return true;
    }),
  };
});
vi.mock('./PluginCode', () => ({ PluginCode: () => null, cleanCodeSpec: (x: unknown) => x }));
vi.mock('./PluginGrid', () => ({ PluginGrid: () => null, cleanGridSpec: (x: unknown) => x }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: async () => {} }));

import { PluginPanelView } from './PluginPanelView';
import { renderPluginPanel } from '../../stores/pluginStore';

const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

describe('a plugin panel', () => {
  let host: HTMLDivElement;
  let root: Root;
  const shadow = () => (host.querySelector('[aria-busy]') as HTMLElement).shadowRoot!;
  const button = (a: string) => shadow().querySelector<HTMLButtonElement>(`[data-action="${a}"]`)!;
  const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true })));

  beforeEach(async () => {
    sent.length = 0;
    finishRun = null;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    // As in the app: React's strict mode, which mounts, cleans up and mounts again in development.
    await act(async () =>
      root.render(
        <StrictMode>
          <PluginPanelView pluginId="p" panelId="sql" />
        </StrictMode>,
      ),
    );
    // Drawn as soon as the plugin's HTML is in.
    for (let i = 0; i < 50 && !host.querySelector('[aria-busy]')?.shadowRoot?.querySelector('[data-action="run"]'); i++) await tick();
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('its tooltips work, also after React mounted it twice (development)', async () => {
    const tipped = shadow().querySelector('[data-tip]')!;
    await act(async () => {
      tipped.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, composed: true }));
      await new Promise((r) => setTimeout(r, 200));
    });
    const tip = shadow().querySelector('.fp-tipbox');
    expect(tip?.hasAttribute('data-show')).toBe(true);
    expect(tip?.textContent).toBe('Explained');
  });

  it('a Stop button (data-while-busy) shows and gets through while another action runs; the others wait', async () => {
    expect(shadow().querySelector('.fp-root')!.hasAttribute('data-busy')).toBe(false);
    await click(button('run'));
    expect(sent).toEqual(['run']);
    expect(shadow().querySelector('.fp-root')!.hasAttribute('data-busy')).toBe(true);
    expect(button('other').hasAttribute('disabled')).toBe(true);
    expect(button('stop').hasAttribute('disabled')).toBe(false);
    // Another button is not sent meanwhile; Stop is.
    await click(button('other'));
    await click(button('stop'));
    expect(sent).toEqual(['run', 'stop']);
    // Drawn again once, when the first action ends.
    const draws = vi.mocked(renderPluginPanel).mock.calls.length;
    await act(async () => finishRun!());
    await tick();
    expect(vi.mocked(renderPluginPanel).mock.calls.length).toBe(draws + 1);
    expect(shadow().querySelector('.fp-root')!.hasAttribute('data-busy')).toBe(false);
  });

  it('a list or a choice with data-action acts when it changes (a change event stays in the panel’s shadow root)', async () => {
    const select = shadow().querySelector('select')!;
    select.value = '3';
    // As the browser sends it: it bubbles, but is not composed, so it never reaches the panel's host element.
    await act(async () => void select.dispatchEvent(new Event('change', { bubbles: true })));
    const radio = shadow().querySelector<HTMLInputElement>('input[type=radio]')!;
    radio.checked = true;
    await act(async () => void radio.dispatchEvent(new Event('change', { bubbles: true })));
    expect(sent).toEqual(['db', 'how']);
  });

  it('its plugin updated while the tab is open (the panel gone a moment): drawn again in the new place, and its buttons work', async () => {
    const state = (globalThis as unknown as { panelState: { registeredPanels: unknown[] } }).panelState;
    // The same tree as at first (only the store changed), so React keeps the component and its refs.
    const draw = () =>
      act(async () =>
        root.render(
          <StrictMode>
            <PluginPanelView pluginId="p" panelId="sql" />
          </StrictMode>,
        ),
      );
    const saved = state.registeredPanels;
    state.registeredPanels = [];
    await draw();
    expect(host.textContent).toContain('not available');
    state.registeredPanels = [{ pluginId: 'p', id: 'sql', title: 'SQL' }];
    await draw();
    for (let i = 0; i < 50 && !host.querySelector('[aria-busy]')?.shadowRoot?.querySelector('[data-action="other"]'); i++) await tick();
    expect(button('other')).not.toBeNull();
    await click(button('other'));
    expect(sent).toEqual(['other']);
    state.registeredPanels = saved;
  });

  it('when nothing runs, Stop is hidden (by the kit’s style); if pressed anyway, it is an ordinary action', async () => {
    await click(button('stop'));
    expect(sent).toEqual(['stop']);
  });
});
