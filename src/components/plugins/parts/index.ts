/**
 * The panel kit's parts: what FilePilot draws and wires in a plugin's panel after its HTML is in place
 * (trees, long lists, charts, JSON, logs, menus, dialogs, popovers, form checks, chips, pagers, …).
 * The plugin view (PluginPanelView) and the kit's gallery both use enhancePanel.
 */
import { chartPart } from './chart';
import { inputsPart } from './inputs';
import { jsonPart } from './json';
import { listPart } from './list';
import { logPart } from './log';
import { overlaysPart } from './overlays';
import { treePart } from './tree';
import { watchFields } from './form';
import { plain } from './dom';
import type { PanelData, PartsHost } from './types';

export type { PanelData, PartsHost, DroppedFile } from './types';
export { actionExtra, afterAction } from './overlays';
export { checkFields, checksBefore, scopeOf } from './form';

/** Elements of the kit that the panel's HTML may hold (kept by the HTML cleaner). */
export const KIT_TAGS = ['fp-tree', 'fp-list', 'fp-chart', 'fp-spark', 'fp-json', 'fp-log', 'fp-dialog', 'fp-menu', 'fp-popover', 'fp-segmented', 'fp-chips', 'fp-pager', 'fp-steps', 'fp-skeleton', 'fp-meter', 'fp-markdown', 'fp-drop'];
/** Attributes of those elements that are not data-*. */
export const KIT_ATTRS = ['heading', 'open', 'label', 'values', 'tone', 'value', 'max', 'unit', 'lines', 'page', 'pages', 'from', 'to', 'total', 'size', 'accept', 'selected', 'width', 'height'];

/** What render() gave beside its HTML, as plain data. */
export function panelData(drawn: unknown): PanelData {
  if (!drawn || typeof drawn !== 'object') return {};
  const o = drawn as Record<string, unknown>;
  const map = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (plain(v) as Record<string, unknown>) : undefined);
  return { trees: map(o.trees), charts: map(o.charts), lists: map(o.lists), json: map(o.json), logs: map(o.logs) };
}

/** Draws and wires every part in the panel; returns what undoes it (before the next draw). */
export function enhancePanel(host: PartsHost): () => void {
  const undo: (() => void)[] = [];
  // The order matters: inputs first (markdown and the rest are drawn from their HTML), overlays last (menus may hold icons and parts).
  for (const part of [inputsPart, treePart, listPart, chartPart, jsonPart, logPart, overlaysPart]) {
    try {
      const u = part(host);
      if (u) undo.push(u);
    } catch (err) {
      // One part that fails leaves the others working.
      console.warn('[plugin panel] a part could not be drawn', err);
    }
  }
  undo.push(watchFields(host.root));
  return () => undo.forEach((u) => u());
}
