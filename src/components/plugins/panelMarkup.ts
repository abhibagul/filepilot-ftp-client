/**
 * A plugin panel's HTML as FilePilot shows it (cleaned, in the kit's look) and the values its actions get.
 * Kept apart from the panel view so the kit's gallery and tests can use them.
 */
import DOMPurify from 'dompurify';
import { PANEL_KIT_CSS } from './panelKit';
import { KIT_ATTRS, KIT_TAGS } from './parts';
import { onColor } from './parts/dom';

// Plugin HTML is shown only after this: no scripts, event handlers, frames,
// forms or embedded objects. Buttons work through data-action (see the docs).
const PURIFY_CONFIG = {
  FORBID_TAGS: ['form', 'iframe', 'frame', 'object', 'embed', 'base', 'meta', 'link', 'script'],
  FORBID_ATTR: ['action', 'formaction', 'target', 'srcset', 'ping'],
  ALLOW_DATA_ATTR: true,
  ADD_TAGS: ['style', 'fp-grid', 'fp-code', ...KIT_TAGS],
  ADD_ATTR: KIT_ATTRS,
  // None of the kit's attributes is a link: their text is kept as it is (else a heading like
  // "Rename user:1" reads as a link to an unknown scheme, and is dropped).
  ADD_URI_SAFE_ATTR: KIT_ATTRS,
  // A <style> at the very start would otherwise be dropped (it is parsed into the head).
  FORCE_BODY: true,
  // Inputs keep any name (name="name", name="size"): the HTML lives in a
  // shadow root, out of the page's document, and has no forms to clobber.
  SANITIZE_DOM: false,
};

/** Turned off in Settings → Appearance: the app's own switch reaches in here too. */
const APP_MOTION_OFF = `:host-context(.reduce-motion) *, :host-context(.reduce-motion) *::before, :host-context(.reduce-motion) *::after { transition: none !important; animation-duration: .001s !important; }`;

export function collectValues(root: ParentNode): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  root.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input[name], select[name], textarea[name]').forEach((el) => {
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
      if (el.type === 'checkbox') values[el.name] = el.checked;
      else if (el.checked) values[el.name] = el.value;
    } else {
      values[el.name] = el.value;
    }
  });
  // The kit's parts: a tree's ticked ids, chips, a segmented control's choice, a list's chosen row.
  root.querySelectorAll<HTMLElement>('[data-fp-name]').forEach((el) => {
    try {
      values[el.dataset.fpName!] = JSON.parse(el.dataset.fpValue ?? 'null');
    } catch {
      // Not ours to read.
    }
  });
  return values;
}

/** Which of these files an <fp-drop accept=".json,.csv"> takes. */
export function accepted(names: string[], accept: string | null): boolean {
  const kinds = String(accept ?? '')
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  return !kinds.length || names.every((n) => kinds.some((k) => (k.startsWith('.') ? n.toLowerCase().endsWith(k) : true)));
}

/** The plugin's HTML, cleaned, in the app's look. */
export function panelMarkup(html: string, bar = false): string {
  const clean = DOMPurify.sanitize(html, PURIFY_CONFIG) as string;
  return `<style>${PANEL_KIT_CSS}${APP_MOTION_OFF}</style><div class="fp-root${bar ? ' fp-bar' : ''}">${clean}</div>`;
}


/** A plugin's accent (manifest "accent", "#rrggbb") as the panel's style: the colour, readable text on it, a selection tint. */
export function accentStyle(accent: unknown): Record<string, string> | undefined {
  const a = String(accent ?? '');
  if (!/^#[0-9a-f]{6}$/i.test(a)) return undefined;
  return { '--fp-accent': a, '--fp-accent-on': onColor(a), '--fp-accent-selected': `color-mix(in srgb, ${a} 16%, transparent)` };
}
