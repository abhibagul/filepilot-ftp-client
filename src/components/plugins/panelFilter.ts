/**
 * Filter as you type: an input with data-filter="sites" hides the elements
 * with data-filter-item="sites" whose text (or data-filter-text) does not
 * hold every word typed; an element with data-filter-empty="sites" shows
 * when none is left. Done here, without a round trip to the plugin.
 */
export function applyFilter(root: ParentNode, group: string, query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  let shown = 0;
  root.querySelectorAll<HTMLElement>(`[data-filter-item="${CSS.escape(group)}"]`).forEach((el) => {
    const text = (el.dataset.filterText ?? el.textContent ?? '').toLowerCase();
    const match = words.every((w) => text.includes(w));
    if (match) {
      el.removeAttribute('data-filter-hidden');
      shown++;
    } else el.setAttribute('data-filter-hidden', '');
  });
  root.querySelectorAll<HTMLElement>(`[data-filter-empty="${CSS.escape(group)}"]`).forEach((el) => {
    if (shown === 0 && words.length) el.removeAttribute('data-filter-hidden');
    else el.setAttribute('data-filter-hidden', '');
  });
}
