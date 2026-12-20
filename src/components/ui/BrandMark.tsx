import { useEffect, useRef, useState } from 'react';

/**
 * The FilePilot mark: the F and its arrow, drawn so they can move apart.
 * - When the window appears, the F settles and the arrow takes off into place.
 * - On hover, the arrow flies once around.
 * - While files are transferred, the arrow keeps flying out and back, with trails.
 * With "Reduce motion" it is the still logo. Decorative: the title says what it is.
 */

/** The F without its arrow (viewBox 0 0 113 93). */
const BODY = 'M0 92 L18 13 Q20 3 30 1 L87 0.5 L94.5 12.5 L72 21 L43 22 L37 40 L70 40 L61 59 L32 59 L24 92 Z';
/** The arrow at the end of the top bar (a little over the F: no seam). */
const ARROW = 'M85 0.5 L113 1 L88 42 L81 26 L83 22 L94 12 Z';

/** Sent once the main window is shown (the splash screen is gone): the intro plays then. */
export const WINDOW_SHOWN_EVENT = 'filepilot:window-shown';

export function BrandMark({
  size = 16,
  busy = false,
  dimmed = false,
  introOnMount = false,
}: {
  size?: number;
  busy?: boolean;
  dimmed?: boolean;
  /** Play the intro as soon as it is shown (not when the window first appears). */
  introOnMount?: boolean;
}) {
  const [intro, setIntro] = useState(false);
  const [hop, setHop] = useState(false);
  const timers = useRef<number[]>([]);

  useEffect(() => {
    const play = () => {
      setIntro(true);
      timers.current.push(window.setTimeout(() => setIntro(false), 1400));
    };
    if (introOnMount) {
      timers.current.push(window.setTimeout(play, 120));
    } else {
      window.addEventListener(WINDOW_SHOWN_EVENT, play);
      // Where no splash hands over (the browser preview): play soon anyway.
      const fallback = window.setTimeout(play, (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ ? 4000 : 300);
      timers.current.push(fallback);
    }
    return () => {
      window.removeEventListener(WINDOW_SHOWN_EVENT, play);
      timers.current.forEach(clearTimeout);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const flyOnce = () => {
    if (hop || busy || intro) return;
    setHop(true);
    timers.current.push(window.setTimeout(() => setHop(false), 1100));
  };

  const state = busy ? ' is-busy' : intro ? ' is-intro' : hop ? ' is-hop' : '';
  return (
    <span className={`brand-mark${state}${dimmed ? ' is-dimmed' : ''}`} aria-hidden onMouseEnter={flyOnce}>
      <svg viewBox="0 0 113 93" width={size} height={Math.round((size * 93) / 113)} overflow="visible">
        <g className="brand-trails">
          <line x1="80" y1="52" x2="58" y2="74" />
          <line x1="100" y1="42" x2="86" y2="56" />
          <line x1="112" y1="18" x2="102" y2="28" />
        </g>
        <path className="brand-body" d={BODY} />
        <path className="brand-arrow" d={ARROW} />
      </svg>
    </span>
  );
}
