/**
 * The plugin kit on its own, for a page outside FilePilot (the starter's `npm run preview`): a panel's HTML and
 * parts drawn exactly as FilePilot draws them (the same cleaner, look and parts), with its icons, in light or
 * dark. Built into packages/plugin-starter/scripts/kit.js by `npm run build:kit`, as the global FilePilotKit.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PANEL_ICONS } from './panelIcons';
import { accentStyle, collectValues, panelMarkup } from './panelMarkup';
import { actionExtra, afterAction, checkFields, checksBefore, enhancePanel, panelData } from './parts';
import { attachTips } from './panelTips';

/** FilePilot's colours (index.css), which the kit reads. */
const THEMES: Record<'dark' | 'light', Record<string, string>> = {
  dark: {
    '--color-surface-1': '#091f2b', '--color-surface-2': '#0c2532', '--color-surface-3': '#0f2a39', '--color-surface-4': '#0d3b33', '--color-surface-hover': '#12303f',
    '--color-tabbar': '#051720', '--color-text-primary': '#e8f0f2', '--color-text-secondary': '#a7b9c3', '--color-text-muted': '#859dab',
    '--color-border': '#183444', '--color-border-hover': '#29495b', '--color-brand-500': '#00b857', '--color-accent-green': '#00b857',
    '--color-accent-red': '#f87171', '--color-accent-amber': '#eab308', '--color-accent-cyan': '#0891b2',
  },
  light: {
    '--color-surface-1': '#ffffff', '--color-surface-2': '#f1f5f4', '--color-surface-3': '#ffffff', '--color-surface-4': '#e1f3ea', '--color-surface-hover': '#f4f6f6',
    '--color-tabbar': '#e6edeb', '--color-text-primary': '#1c2d38', '--color-text-secondary': '#46565f', '--color-text-muted': '#56676f',
    '--color-border': '#d8e2e0', '--color-border-hover': '#b2c2bf', '--color-brand-500': '#00b857', '--color-accent-green': '#00b857',
    '--color-accent-red': '#b91c1c', '--color-accent-amber': '#eab308', '--color-accent-cyan': '#0891b2',
  },
};

const iconSvg = (name: string) => {
  const Icon = PANEL_ICONS[name];
  return Icon ? renderToStaticMarkup(createElement(Icon, { size: '100%', 'aria-hidden': true })) : '';
};

/**
 * Draws a panel into `host`: render()'s result (an HTML string, or { html, trees, charts, … }).
 * onAction(action, values) is told of each click, as the plugin's onAction would be.
 */
export function showPanel(host: HTMLElement, drawn: unknown, options: { theme?: 'dark' | 'light'; accent?: string; onAction?: (action: string, values: Record<string, unknown>) => void } = {}) {
  const theme = THEMES[options.theme ?? 'dark'] ?? THEMES.dark;
  for (const [k, v] of Object.entries({ ...theme, ...(accentStyle(options.accent) ?? {}) })) host.style.setProperty(k, v);
  host.style.background = theme['--color-surface-1'];
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  const html = typeof drawn === 'string' ? drawn : String((drawn as { html?: unknown })?.html ?? '');
  root.innerHTML = panelMarkup(html);
  const icons = () => root.querySelectorAll<HTMLElement>('i[data-icon]').forEach((el) => !el.firstChild && (el.innerHTML = iconSvg(el.dataset.icon || '')));
  const tell = (action: string, extra: Record<string, unknown> = {}, target?: HTMLElement) => {
    afterAction(target, root);
    options.onAction?.(action, { ...collectValues(root), ...actionExtra(target), ...extra });
  };
  enhancePanel({
    root,
    host,
    data: panelData(drawn),
    keep: new Map(),
    act: (a, extra, target) => tell(a, extra, target),
    copy: (t) => void navigator.clipboard?.writeText(t).catch(() => {}),
    iconsChanged: () => queueMicrotask(icons),
    drop: (el, e) => tell(el.dataset.action || 'drop', { files: e?.dataTransfer ? Array.from(e.dataTransfer.files).map((f) => ({ name: f.name, size: f.size })) : [] }, el),
  });
  attachTips(root);
  icons();
  host.addEventListener('click', (e) => {
    const path = e.composedPath() as HTMLElement[];
    if (path.some((el) => el instanceof HTMLAnchorElement)) return;
    const target = path.find((el) => el instanceof HTMLElement && el.dataset?.action) as HTMLElement | undefined;
    if (!target || target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && (target.type === 'checkbox' || target.type === 'radio'))) return;
    e.preventDefault();
    if (checksBefore(target) && !checkFields(target.closest('fp-dialog, fp-popover, [data-form]') ?? root)) return;
    tell(target.dataset.action!, {}, target);
  });
}
