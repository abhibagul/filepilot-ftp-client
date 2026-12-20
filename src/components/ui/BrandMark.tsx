/**
 * The FilePilot mark: the F and its arrow, drawn so they can move apart.
 * It settles in once when the app opens, and the arrow flies (with short
 * trails) while files are being transferred. With "Reduce motion" it is the
 * still logo. Decorative: the window title says what it is.
 */

/** The F without its arrow (viewBox 0 0 113 93). */
const BODY = 'M0 92 L18 13 Q20 3 30 1 L87 0.5 L94.5 12.5 L72 21 L43 22 L37 40 L70 40 L61 59 L32 59 L24 92 Z';
/** The arrow at the end of the top bar (a little over the F: no seam). */
const ARROW = 'M85 0.5 L113 1 L88 42 L81 26 L83 22 L94 12 Z';

export function BrandMark({ size = 16, busy = false, dimmed = false }: { size?: number; busy?: boolean; dimmed?: boolean }) {
  return (
    <span className={`brand-mark${busy ? ' is-busy' : ''}${dimmed ? ' is-dimmed' : ''}`} aria-hidden>
      <svg viewBox="0 0 113 93" width={size} height={Math.round((size * 93) / 113)} overflow="visible">
        <g className="brand-trails">
          <line x1="86" y1="49" x2="75" y2="60" />
          <line x1="101" y1="38" x2="94" y2="45" />
        </g>
        <path className="brand-body" d={BODY} />
        <path className="brand-arrow" d={ARROW} />
      </svg>
    </span>
  );
}
