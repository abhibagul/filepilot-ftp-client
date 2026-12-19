/**
 * The first-run tour: a few stops that light up the part of the window they
 * are about (tabs, panes, the bottom panel, …). Shown once (also to people
 * updating, as much is new), skippable, and again from the command palette
 * ("Take the tour"). Keys: → or Enter next, ← back, Esc skip.
 */
import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { create } from 'zustand';
import { ArrowLeft, ArrowRight, X } from 'lucide-react';

export const TOUR_KEY = 'filepilot_tour_done';
const TOUR_VERSION = '0.5';

export interface TourStep {
  /** The part of the window it is about (a CSS selector); none: in the middle. */
  anchor?: string;
  /** Where the card goes next to it. */
  place?: 'below' | 'above' | 'right';
  title: string;
  body: string;
}

export const TOUR_STEPS: TourStep[] = [
  {
    title: 'Welcome to FilePilot',
    body: 'Servers, cloud storage and this computer, side by side. A quick look around: seven stops, under a minute. Esc skips it.',
  },
  {
    anchor: '[data-region="Sidebar"]',
    place: 'right',
    title: 'Everything you keep',
    body: 'Saved connections, this computer’s folders, workflows and plugins. Open a connection and it gets its own tab.',
  },
  {
    anchor: '[data-region="Tabs"]',
    place: 'below',
    title: 'A tab for each place',
    body: 'Each server or folder you open is a tab. Hover one to see where it is and what is transferring; drag to reorder; Alt+1…9 jumps to one; drop files on a tab to copy them there.',
  },
  {
    anchor: '[data-region="Left file list"]',
    place: 'right',
    title: 'Two panes',
    body: 'Drag files from one pane to the other to copy them. Right-click for everything else. Deleting moves files to a bin, and Ctrl+Z undoes it.',
  },
  {
    anchor: '[data-region="Transfers panel"]',
    place: 'above',
    title: 'Transfers, sync, logs and terminals',
    body: 'Running, waiting, failed and finished transfers (with Retry), folder sync, what FilePilot said to the servers, and command lines. Drag these tabs into the order you like.',
  },
  {
    anchor: '[data-region="Toolbar"]',
    place: 'below',
    title: 'Commands',
    body: 'The common ones are here. Ctrl+K finds any command by its name, from opening a bin to taking this tour again.',
  },
  {
    title: 'Safety nets',
    body: 'Deleted files can be put back, transfers are checked, and when a server refuses for lack of permission FilePilot can offer sudo. Each can be turned on or off in Settings → Safety.',
  },
];

interface TourState {
  open: boolean;
  step: number;
  start: () => void;
  /** Close; `seen` marks it seen so it does not start again by itself. */
  close: (seen?: boolean) => void;
  go: (step: number) => void;
}

export const useTour = create<TourState>((set) => ({
  open: false,
  step: 0,
  start: () => set({ open: true, step: 0 }),
  close: (seen = true) => {
    if (seen) localStorage.setItem(TOUR_KEY, TOUR_VERSION);
    set({ open: false });
  },
  go: (step) => set({ step: Math.max(0, Math.min(TOUR_STEPS.length - 1, step)) }),
}));

export const startTour = () => useTour.getState().start();

/** Start the tour on the first start (after this version). */
export function startTourOnce(delay = 900): () => void {
  // Not in the end-to-end test build (it would sit over the window).
  if (localStorage.getItem(TOUR_KEY) === TOUR_VERSION || import.meta.env.MODE === 'e2e') return () => {};
  const t = window.setTimeout(() => useTour.getState().start(), delay);
  return () => window.clearTimeout(t);
}

const CARD_W = 340;
const GAP = 12;

function useAnchorRect(selector: string | undefined, step: number): DOMRect | null {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const measure = useCallback(() => {
    const el = selector ? document.querySelector(selector) : null;
    const r = el?.getBoundingClientRect();
    setRect(r && r.width > 0 && r.height > 0 ? r : null);
  }, [selector]);
  useLayoutEffect(() => {
    measure();
  }, [measure, step]);
  useEffect(() => {
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure]);
  return rect;
}

export function Tour() {
  const { open, step, close, go } = useTour();
  const current = TOUR_STEPS[step];
  const rect = useAnchorRect(open ? current?.anchor : undefined, step);
  const last = step === TOUR_STEPS.length - 1;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowRight' || e.key === 'Enter') (last ? close() : go(step + 1));
      else if (e.key === 'ArrowLeft') go(step - 1);
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, step, last, close, go]);

  if (!open || !current) return null;

  // The card: next to what it is about, kept inside the window; else in the middle.
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let cardStyle: React.CSSProperties;
  if (rect) {
    let left = rect.left;
    let top = rect.bottom + GAP;
    if (current.place === 'right') {
      left = rect.right + GAP;
      top = rect.top + 16;
      if (left + CARD_W > vw - 8) left = Math.max(8, rect.left + 16);
    } else if (current.place === 'above') {
      top = Math.max(8, rect.top - GAP - 210);
    }
    left = Math.max(8, Math.min(left, vw - CARD_W - 8));
    top = Math.max(8, Math.min(top, vh - 230));
    cardStyle = { left, top, width: CARD_W };
  } else {
    cardStyle = { left: Math.max(8, (vw - 380) / 2), top: Math.max(8, vh / 2 - 130), width: 380 };
  }

  return (
    <div className="fixed inset-0 z-[95]" role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-body">
      {/* Everything dims but the part this stop is about. */}
      {rect ? (
        <div
          aria-hidden
          className="fixed rounded-xl ring-2 ring-brand-500 pointer-events-none transition-all duration-200"
          style={{ left: rect.left - 4, top: rect.top - 4, width: rect.width + 8, height: rect.height + 8, boxShadow: '0 0 0 9999px rgb(2 10 16 / 0.6)' }}
        />
      ) : (
        <div aria-hidden className="fixed inset-0 bg-[rgb(2_10_16/0.6)]" />
      )}
      <div className="fixed rounded-xl border border-border-hover bg-surface-1 shadow-2xl text-left animate-scale-in" style={cardStyle}>
        <div className="px-4 pt-3.5 pb-3">
          <div className="flex items-center gap-2">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-brand-500">
              {step + 1} of {TOUR_STEPS.length}
            </span>
            <div className="flex-1" />
            <button type="button" onClick={() => close()} aria-label="Skip the tour" className="w-6 h-6 rounded-md flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer">
              <X size={13} />
            </button>
          </div>
          <h3 id="tour-title" className="m-0 mt-1 text-sm font-bold text-text-primary">
            {current.title}
          </h3>
          <p id="tour-body" className="m-0 mt-1.5 text-xs leading-relaxed text-text-secondary">
            {current.body}
          </p>
        </div>
        <div className="flex items-center gap-2 px-4 py-2.5 border-t border-border bg-surface-2/50 rounded-b-xl">
          <div className="flex gap-1" aria-hidden>
            {TOUR_STEPS.map((_, i) => (
              <span key={i} className={`w-1.5 h-1.5 rounded-full ${i === step ? 'bg-brand-500' : 'bg-border-hover'}`} />
            ))}
          </div>
          <div className="flex-1" />
          {step > 0 && (
            <button type="button" onClick={() => go(step - 1)} className="h-7 px-2.5 rounded-lg inline-flex items-center gap-1 text-[11px] font-semibold border border-border bg-transparent text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer">
              <ArrowLeft size={11} /> Back
            </button>
          )}
          <button
            type="button"
            autoFocus
            onClick={() => (last ? close() : go(step + 1))}
            className="h-7 px-3 rounded-lg inline-flex items-center gap-1 text-[11px] font-semibold border-none bg-brand-600 hover:bg-brand-500 text-white cursor-pointer"
          >
            {last ? 'Done' : step === 0 ? 'Show me' : 'Next'} {!last && <ArrowRight size={11} />}
          </button>
        </div>
      </div>
    </div>
  );
}
