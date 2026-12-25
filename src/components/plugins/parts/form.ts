/**
 * Fields that check themselves: data-required, data-min, data-max (numbers), data-minlength, data-maxlength,
 * data-pattern (the whole value), type="email" / "url", and data-error for the sentence to show. They are
 * checked before an action of a primary button (or one with data-check) and of a text box's data-submit, in
 * the dialog, popover or [data-form] the button is in (else the panel); the plugin hears of the action only
 * when every field there is right. A field marked wrong is checked again as it is typed in.
 */

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

const RULES = ['data-required', 'data-min', 'data-max', 'data-minlength', 'data-maxlength', 'data-pattern'];
const ruled = (el: Element) => RULES.some((r) => el.hasAttribute(r)) || (el instanceof HTMLInputElement && (el.type === 'email' || el.type === 'url'));

/** What is wrong with a field's value (in words), or null. */
export function problemOf(el: Field): string | null {
  const own = el.getAttribute('data-error');
  const v = el instanceof HTMLInputElement && el.type === 'checkbox' ? (el.checked ? 'on' : '') : el.value.trim();
  const say = (words: string) => own || words;
  if (el.hasAttribute('data-required') && !v) return say(el instanceof HTMLInputElement && el.type === 'checkbox' ? 'Tick this to go on' : 'Needed');
  if (!v) return null;
  const min = el.getAttribute('data-min');
  const max = el.getAttribute('data-max');
  if (min !== null || max !== null) {
    const n = Number(v);
    if (!Number.isFinite(n)) return say('A number');
    if ((min !== null && n < Number(min)) || (max !== null && n > Number(max))) return say(min !== null && max !== null ? `From ${min} to ${max}` : min !== null ? `${min} or more` : `${max} or less`);
  }
  const minL = Number(el.getAttribute('data-minlength'));
  const maxL = Number(el.getAttribute('data-maxlength'));
  if (minL && v.length < minL) return say(`At least ${minL} characters`);
  if (maxL && v.length > maxL) return say(`At most ${maxL} characters`);
  const pattern = el.getAttribute('data-pattern');
  if (pattern) {
    try {
      if (!new RegExp(`^(?:${pattern})$`).test(v)) return say('Not in the right form');
    } catch {
      // A pattern that is not a regular expression checks nothing.
    }
  }
  if (el instanceof HTMLInputElement && el.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return say('An email address, e.g. ada@example.com');
  if (el instanceof HTMLInputElement && el.type === 'url' && !/^https?:\/\/[^\s/]+\.[^\s]+$|^https?:\/\/localhost(:\d+)?/i.test(v)) return say('A whole address, e.g. https://example.com');
  return null;
}

function mark(el: Field, problem: string | null) {
  const holder = el.closest('label, .fp-field') ?? el.parentElement;
  let msg = (el.nextElementSibling?.classList.contains('fp-field-error') ? el.nextElementSibling : holder?.querySelector(':scope > .fp-field-error')) as HTMLElement | null;
  if (!problem) {
    el.removeAttribute('aria-invalid');
    msg?.remove();
    return;
  }
  el.setAttribute('aria-invalid', 'true');
  if (!msg) {
    msg = document.createElement('span');
    msg.className = 'fp-field-error';
    msg.setAttribute('role', 'alert');
    el.after(msg);
  }
  msg.textContent = problem;
}

/** Where an action's fields are: its dialog, popover or [data-form], else the whole panel. */
export const scopeOf = (target: Element, root: ParentNode): ParentNode => target.closest('fp-dialog, fp-popover, [data-form]') ?? root;

/** Whether this action is checked first: a primary button, data-check, or a text box's data-submit. */
export const checksBefore = (target: Element | undefined) => !!target && (target.hasAttribute('data-check') || target.hasAttribute('data-submit') || (target instanceof HTMLButtonElement && target.classList.contains('primary')));

/** Checks the fields there; marks those that are wrong and puts the keys on the first. True when all are right. */
export function checkFields(scope: ParentNode): boolean {
  let first: Field | null = null;
  for (const el of Array.from(scope.querySelectorAll<Field>('input, select, textarea'))) {
    if (!ruled(el) || el.disabled) continue;
    // Fields of a dialog or popover that is not showing are not this action's.
    const hidden = el.closest('fp-dialog:not([open]), fp-popover:not([data-open])');
    if (hidden && hidden !== scope) continue;
    const p = problemOf(el);
    mark(el, p);
    if (p && !first) first = el;
  }
  first?.focus();
  return !first;
}

/** A field marked wrong is checked again as it changes. */
export function watchFields(root: ShadowRoot) {
  const on = (e: Event) => {
    const el = e.composedPath()[0];
    if ((el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) && el.getAttribute('aria-invalid') === 'true') mark(el, problemOf(el));
  };
  root.addEventListener('input', on);
  root.addEventListener('change', on);
  return () => {
    root.removeEventListener('input', on);
    root.removeEventListener('change', on);
  };
}
