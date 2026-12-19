/**
 * Names Windows cannot hold (the same rules as the engine's winname.rs, for
 * single downloads named here): `< > : " / \ | ? *` and control characters
 * become `_`, trailing dots and spaces go, device names get a `_` in front.
 */
export function windowsSafeName(name: string): string {
  // eslint-disable-next-line no-control-regex
  let s = name.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_').replace(/[ .]+$/, '');
  if (!s) s = 'unnamed';
  const stem = s.split('.')[0].trimEnd().toUpperCase();
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem)) s = `_${s}`;
  return s;
}

/**
 * Names for several downloads into one folder of this computer: safe for
 * Windows, and apart from each other and from `existing` names where case is
 * ignored. Names that need no change are left alone (the "file exists"
 * question already covered them).
 */
export function downloadNames(names: string[], existing: string[], strict: boolean, caseInsensitive: boolean): string[] {
  const key = (n: string) => (caseInsensitive ? n.toLowerCase() : n);
  const taken = new Set<string>();
  const there = new Set(existing.map(key));
  return names.map((name) => {
    const safe = strict ? windowsSafeName(name) : name;
    let out = safe;
    const clash = (n: string) => taken.has(key(n)) || (n !== name && there.has(key(n)));
    if (clash(out)) {
      const dot = safe.lastIndexOf('.');
      const [stem, ext] = dot > 0 ? [safe.slice(0, dot), safe.slice(dot)] : [safe, ''];
      for (let i = 2; clash(out); i++) out = `${stem} (${i})${ext}`;
    }
    taken.add(key(out));
    return out;
  });
}
