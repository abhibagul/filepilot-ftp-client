/**
 * Name patterns for "Select by pattern": `*.php`, `wp-*`, `img??.jpg`.
 * Several patterns can be given at once, separated by spaces, commas or
 * semicolons; a name matches if any of them does. Case is ignored.
 */
export function patternMatcher(input: string): ((name: string) => boolean) | null {
  const parts = input
    .split(/[\s,;]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  const res = parts.map((p) => {
    // A bare word means "names containing it" (like the filter box).
    const glob = /[*?]/.test(p) ? p : `*${p}*`;
    const body = glob
      .split('')
      .map((ch) => (ch === '*' ? '.*' : ch === '?' ? '.' : ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')))
      .join('');
    return new RegExp(`^${body}$`, 'i');
  });
  return (name) => res.some((re) => re.test(name));
}
