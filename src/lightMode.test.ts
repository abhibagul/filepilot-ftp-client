/**
 * Light mode: colours written for dark screens (light tints of red, cyan,
 * slate…, dark red panels, white text on hover) must each have a light-mode
 * rule in index.css, or a dark: variant next to them. A new one fails here.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname);
const css = readFileSync(join(root, 'index.css'), 'utf8');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return files(p);
    return p.endsWith('.tsx') && !p.endsWith('.test.tsx') ? [p] : [];
  });
}

/** Light tints, very dark panels and borders, white on hover, bright hex text. */
const DARK_ONLY = /(?<![\w:-])((?:hover:|group-hover:)?(?:text-(?:red|rose|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|slate|gray|zinc|neutral|stone)-(?:200|300|400)|bg-[a-z]+-9[05]0(?:\/\d+)?|border-[a-z]+-9[05]0(?:\/\d+)?|border-[a-z]+-900\/\d+|hover:text-white|text-\[#(?:facc15|38bdf8|00ff66)\]))(?![\w/-])/g;

// The terminal colour themes set their own dark background.
const OWN_BACKGROUND = ['components/layout/TerminalPanel.tsx'];

/** The selector index.css would use for `cls` (escaped as Tailwind writes it). */
function selector(cls: string): string {
  const escaped = cls.replace(/[:/[\]#]/g, (c) => `\\${c}`);
  if (cls.startsWith('group-hover:')) return `.group:hover .${escaped}`;
  if (cls.startsWith('hover:')) return `.${escaped}:hover`;
  return `.${escaped}`;
}

describe('light mode', () => {
  it('has a light-mode rule for every colour written for dark screens', () => {
    const missing = new Set<string>();
    for (const f of files(join(root, 'components')).concat(files(join(root, 'views')))) {
      if (OWN_BACKGROUND.some((o) => f.replace(/\\/g, '/').endsWith(o))) continue;
      for (const m of readFileSync(f, 'utf8').matchAll(DARK_ONLY)) {
        const cls = m[1];
        if (!css.includes(selector(cls))) missing.add(`${cls} (${f.slice(root.length + 1)})`);
      }
    }
    expect([...missing]).toEqual([]);
  });

  it('notices such colours (and not their dark: variants)', () => {
    const found = [...'a text-red-400 dark:text-red-300 hover:text-white bg-red-950/40 text-lime-300 text-red-700'.matchAll(DARK_ONLY)].map((m) => m[1]);
    expect(found).toEqual(['text-red-400', 'hover:text-white', 'bg-red-950/40', 'text-lime-300']);
    // ...and that index.css covers the common ones, but not lime.
    expect(css.includes(selector('text-red-400'))).toBe(true);
    expect(css.includes(selector('text-lime-300'))).toBe(false);
  });
});
