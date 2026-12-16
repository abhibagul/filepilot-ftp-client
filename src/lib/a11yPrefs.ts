import { create } from 'zustand';

/**
 * Accessibility preferences, kept on this computer:
 *  - zoom: everything bigger or smaller (Ctrl+= / Ctrl+- / Ctrl+0);
 *  - motion: animations follow the system setting, or are always reduced.
 */

export type MotionPref = 'system' | 'reduce';

export const ZOOM_STEPS = [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.5, 1.75, 2];

const ZOOM_KEY = 'filepilot-zoom';
const MOTION_KEY = 'filepilot-motion';

interface A11yState {
  zoom: number;
  motion: MotionPref;
  setZoom: (zoom: number) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  setMotion: (motion: MotionPref) => void;
}

function readZoom(): number {
  const z = parseFloat(localStorage.getItem(ZOOM_KEY) || '1');
  return Number.isFinite(z) && z >= ZOOM_STEPS[0] && z <= ZOOM_STEPS[ZOOM_STEPS.length - 1] ? z : 1;
}

async function applyZoom(zoom: number) {
  if ((window as any).__TAURI_INTERNALS__?.metadata?.currentWebview && !(window as any).__mockEmit) {
    try {
      const { getCurrentWebview } = await import('@tauri-apps/api/webview');
      await getCurrentWebview().setZoom(zoom);
      return;
    } catch (err) {
      console.warn('Could not zoom the window:', err);
    }
  }
  // Browser preview.
  (document.documentElement.style as any).zoom = zoom === 1 ? '' : String(zoom);
}

function applyMotion(motion: MotionPref) {
  document.documentElement.classList.toggle('reduce-motion', motion === 'reduce');
}

export const useA11yPrefs = create<A11yState>((set, get) => ({
  zoom: 1,
  motion: 'system',
  setZoom: (zoom) => {
    const z = Math.min(ZOOM_STEPS[ZOOM_STEPS.length - 1], Math.max(ZOOM_STEPS[0], zoom));
    localStorage.setItem(ZOOM_KEY, String(z));
    set({ zoom: z });
    applyZoom(z);
  },
  zoomIn: () => {
    const next = ZOOM_STEPS.find((s) => s > get().zoom + 0.001);
    if (next) get().setZoom(next);
  },
  zoomOut: () => {
    const prev = [...ZOOM_STEPS].reverse().find((s) => s < get().zoom - 0.001);
    if (prev) get().setZoom(prev);
  },
  setMotion: (motion) => {
    localStorage.setItem(MOTION_KEY, motion);
    set({ motion });
    applyMotion(motion);
  },
}));

/** At startup: apply what was saved. */
export function initA11yPrefs() {
  const zoom = readZoom();
  const motion: MotionPref = localStorage.getItem(MOTION_KEY) === 'reduce' ? 'reduce' : 'system';
  useA11yPrefs.setState({ zoom, motion });
  if (zoom !== 1) applyZoom(zoom);
  applyMotion(motion);
}
