// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Tour, TOUR_KEY, TOUR_STEPS, startTourOnce, useTour } from './Tour';

let root: Root;
let host: HTMLDivElement;
const key = (k: string) => act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
const title = () => host.querySelector('#tour-title')?.textContent;

describe('the first-run tour', () => {
  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.removeItem(TOUR_KEY);
    useTour.setState({ open: false, step: 0 });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(<Tour />));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    document.querySelectorAll('[data-region]').forEach((e) => e.remove());
    vi.useRealTimers();
  });

  it('starts once on its own, and not again once seen', async () => {
    vi.useFakeTimers();
    startTourOnce(10);
    await act(async () => void vi.advanceTimersByTime(20));
    expect(title()).toBe('Welcome to FilePilot');
    await key('Escape');
    expect(useTour.getState().open).toBe(false);
    expect(localStorage.getItem(TOUR_KEY)).toBeTruthy();
    startTourOnce(10);
    await act(async () => void vi.advanceTimersByTime(20));
    expect(useTour.getState().open).toBe(false);
  });

  it('goes through every stop with the keys, lighting up what it is about', async () => {
    const tabs = document.createElement('div');
    tabs.setAttribute('data-region', 'Tabs');
    tabs.getBoundingClientRect = () => ({ left: 10, top: 40, right: 610, bottom: 80, width: 600, height: 40, x: 10, y: 40, toJSON: () => ({}) });
    document.body.appendChild(tabs);
    await act(async () => useTour.getState().start());
    const seen: string[] = [];
    for (let i = 0; i < TOUR_STEPS.length; i++) {
      seen.push(title()!);
      if (TOUR_STEPS[i].title === 'A tab for each place') {
        // The tabs are lit up (a ring around them), the card below them.
        const ring = host.querySelector('.ring-brand-500') as HTMLElement;
        expect(ring.style.top).toBe('36px');
      }
      await key('ArrowRight');
    }
    expect(seen).toEqual(TOUR_STEPS.map((s) => s.title));
    // Past the last stop: done.
    expect(useTour.getState().open).toBe(false);
  });

  it('shows a stop in the middle when what it is about is not on screen', async () => {
    await act(async () => useTour.getState().start());
    await key('ArrowRight');
    await key('ArrowRight');
    expect(title()).toBe('A tab for each place');
    expect(host.querySelector('.ring-brand-500')).toBeNull();
    await key('ArrowLeft');
    expect(title()).toBe('Everything you keep');
  });
});
