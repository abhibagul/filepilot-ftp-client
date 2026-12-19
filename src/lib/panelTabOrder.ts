/**
 * The order of the bottom panel's tabs, as the user arranged them by
 * dragging. Saved durably (kept in the app's database, part of backups).
 */
import { saveDurable } from './durableStorage';

const KEY = 'filepilot_panel_tab_order';

/** `saved` made to hold exactly `ids`: unknown ones dropped, new ones added at the end. */
export function normalizeOrder<T extends string>(saved: readonly string[], ids: readonly T[]): T[] {
  const known = saved.filter((id): id is T => (ids as readonly string[]).includes(id));
  const unique = known.filter((id, i) => known.indexOf(id) === i);
  return [...unique, ...ids.filter((id) => !unique.includes(id))];
}

/** Move the item at `from` so it lands before the item now at `to` (`to` = length: to the end). */
export function moveTo<T>(order: readonly T[], from: number, to: number): T[] {
  const next = [...order];
  const [item] = next.splice(from, 1);
  next.splice(to > from ? to - 1 : to, 0, item);
  return next;
}

export function loadPanelOrder<T extends string>(ids: readonly T[]): T[] {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '[]');
    return normalizeOrder(Array.isArray(saved) ? saved : [], ids);
  } catch {
    return [...ids];
  }
}

export function savePanelOrder(order: readonly string[]): void {
  saveDurable(KEY, JSON.stringify(order));
}
