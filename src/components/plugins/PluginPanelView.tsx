import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Loader2, AlertTriangle, RefreshCw } from 'lucide-react';
import { usePluginStore, renderPluginPanel, sendPluginPanelAction, type PanelPlace } from '../../stores/pluginStore';
import { useModalStore } from '../../stores/modalStore';
import { PanelIcon } from './PluginParts';
import { applyFilter } from './panelFilter';
import { applyResizers } from './panelResize';
import { attachTips } from './panelTips';
import { PluginGrid, cleanGridSpec, type GridSpec } from './PluginGrid';
import { PluginCode, cleanCodeSpec, type CodeSpec } from './PluginCode';
import { accentStyle, accepted, collectValues, panelMarkup } from './panelMarkup';

export { accepted, collectValues, panelMarkup } from './panelMarkup';
import { actionExtra, afterAction, checkFields, checksBefore, enhancePanel, panelData, scopeOf } from './parts';
import { captureDrop, isOsFileDrag, stageDrop } from '../../lib/osDrop';
import { useToastStore } from '../../stores/toastStore';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { invoke } from '@tauri-apps/api/core';
import type { Grant } from '../../lib/pluginContributions';

/**
 * A plugin's panel (registerPanel): its HTML, cleaned, in a shadow root, in
 * the app's theme, with its buttons, links and icons working. Shown in the
 * sidebar, or in a tab.
 */
export function PluginPanelView({
  pluginId,
  panelId,
  place,
  kind = 'panel',
}: {
  pluginId: string;
  panelId: string;
  /** Shown for a folder (a Git repository), with the plugin's state (a tab). */
  place?: PanelPlace;
  /** "folderView": a bar above the file list, drawn compact. */
  kind?: 'panel' | 'folderView';
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const shadowRef = useRef<ShadowRoot | null>(null);
  // Tooltips drawn above the whole panel (data-tip), set up once per panel.
  const stopTips = useRef<(() => void) | null>(null);
  // Gone: its tooltips' listeners go too, and are attached again if it comes back (React mounts twice in development).
  useEffect(
    () => () => {
      stopTips.current?.();
      stopTips.current = null;
      partsUndo.current?.();
      partsUndo.current = null;
    },
    [],
  );
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  // <i data-icon="Cloud"> in the panel: drawn by the app, into those elements.
  const [icons, setIcons] = useState<{ el: Element; name: string }[]>([]);
  // What was typed in filter boxes: kept when the panel is drawn again.
  const filters = useRef<Record<string, string>>({});
  // <fp-grid data-grid="id">: spreadsheets the app draws there, with render()'s grids.
  const [grids, setGrids] = useState<{ el: Element; id: string; spec: GridSpec }[]>([]);
  // <fp-code name="…">: code editors the app draws over those places.
  const [codes, setCodes] = useState<{ el: Element; id: string; spec: CodeSpec; initial: string }[]>([]);
  const outerRef = useRef<HTMLDivElement>(null);
  const performRef = useRef<(action: string, extra: Record<string, unknown>, target?: HTMLElement, grants?: Grant[]) => Promise<void>>(async () => {});
  // The kit's parts: what each keeps between redraws (open nodes, scroll), and what undoes them.
  const partsKeep = useRef(new Map<string, unknown>());
  const partsUndo = useRef<(() => void) | null>(null);
  const keptFor = useRef<string | null>(null);
  const iconScan = useRef(false);

  const registeredPanel = usePluginStore((s) => s.registeredPanels.find((p) => p.pluginId === pluginId && p.id === panelId));
  // The plugin's own accent colour (manifest "accent").
  const accent = usePluginStore((s) => s.plugins.find((p) => p.manifest.id === pluginId)?.manifest.accent);
  const accentVars = accentStyle(accent) as React.CSSProperties | undefined;
  const view = usePluginStore((s) => (kind === 'folderView' ? s.registeredFolderViews.find((v) => v.pluginId === pluginId && v.id === panelId) : undefined));
  const panel = kind === 'folderView' ? (view ? { title: view.title } : undefined) : registeredPanel;
  const revision = usePluginStore((s) => s.panelRevisions[`${pluginId}:${panelId}`] || 0);
  // Drawn again when the folder (or the tab's state) changes.
  const placeKey = JSON.stringify(place ?? null);

  const draw = useCallback(async () => {
    const host = hostRef.current;
    if (!host || !panel) return;
    // Another host element: the panel was gone a moment (its plugin updated or restarted while the tab was open),
    // and this one is new. It is drawn in its own shadow root, not the old one, which is no longer on screen.
    if (shadowRef.current && shadowRef.current.host !== host) {
      stopTips.current?.();
      stopTips.current = null;
      partsUndo.current?.();
      partsUndo.current = null;
      shadowRef.current = null;
    }
    if (!shadowRef.current) shadowRef.current = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    if (!stopTips.current) stopTips.current = attachTips(shadowRef.current);
    try {
      const drawn = await renderPluginPanel(pluginId, panelId, place, kind);
      const html = typeof drawn === 'string' ? drawn : String((drawn as { html?: unknown })?.html ?? '');
      const gridSpecs = typeof drawn === 'object' && drawn && typeof (drawn as { grids?: unknown }).grids === 'object' ? ((drawn as { grids: Record<string, unknown> }).grids ?? {}) : {};
      const codeSpecs = typeof drawn === 'object' && drawn && typeof (drawn as { code?: unknown }).code === 'object' ? ((drawn as unknown as { code: Record<string, unknown> }).code ?? {}) : {};
      // Keep a text box's place while the panel is drawn again (an SQL editor).
      const focusedName = (shadowRef.current.activeElement as HTMLInputElement | null)?.name;
      const shadow = shadowRef.current;
      partsUndo.current?.();
      partsUndo.current = null;
      // Another folder or tab state: parts start afresh.
      if (keptFor.current !== placeKey) {
        partsKeep.current.clear();
        keptFor.current = placeKey;
      }
      shadow.innerHTML = panelMarkup(html, kind === 'folderView');
      partsUndo.current = enhancePanel({
        root: shadow,
        host,
        data: panelData(drawn),
        keep: partsKeep.current,
        act: (action, extra, target) => void performRef.current(action, extra ?? {}, target),
        copy: (t) => {
          navigator.clipboard?.writeText(t).then(
            () => useToastStore.getState().addToast('Copied', 'success', 1500),
            () => useToastStore.getState().addToast('Could not copy', 'error'),
          );
        },
        iconsChanged: () => {
          // Drawn again by a part (a tree opened): its icons too, once per turn.
          if (iconScan.current) return;
          iconScan.current = true;
          queueMicrotask(() => {
            iconScan.current = false;
            if (shadowRef.current) setIcons(Array.from(shadowRef.current.querySelectorAll('i[data-icon]')).map((el) => ({ el, name: el.getAttribute('data-icon') || '' })));
          });
        },
        drop: (el, e) => void dropOn(el, e),
      });
      // data-autofocus: the field to type in as it appears (e.g. a quick-open box); else the one that had the keys.
      const autofocus = shadowRef.current.querySelector<HTMLElement>('[data-autofocus]');
      if (autofocus) autofocus.focus();
      else if (focusedName) shadowRef.current.querySelector<HTMLElement>(`[name="${CSS.escape(focusedName)}"]`)?.focus();
      for (const input of Array.from(shadowRef.current.querySelectorAll<HTMLInputElement>('input[data-filter]'))) {
        const group = input.dataset.filter || '';
        const q = filters.current[group];
        if (q) input.value = q;
        else filters.current[group] = input.value;
        applyFilter(shadowRef.current, group, input.value);
      }
      // data-resize: parts people drag to size, kept per plugin and panel.
      applyResizers(shadowRef.current, `${pluginId}.${panelId}`);
      shadowRef.current.querySelectorAll<HTMLElement>('[data-filter-empty]').forEach((el) => {
        if (!filters.current[el.dataset.filterEmpty || '']) el.setAttribute('data-filter-hidden', '');
      });
      setIcons(Array.from(shadowRef.current.querySelectorAll('i[data-icon]')).map((el) => ({ el, name: el.getAttribute('data-icon') || '' })));
      setCodes(
        kind === 'folderView'
          ? []
          : Array.from(shadowRef.current.querySelectorAll('fp-code[name]')).map((el) => {
              const initial = el.textContent ?? '';
              el.textContent = '';
              const id = el.getAttribute('name') || '';
              return { el, id, spec: cleanCodeSpec(codeSpecs[id] ?? { language: el.getAttribute('data-language') }), initial };
            }),
      );
      setGrids(
        kind === 'folderView'
          ? []
          : Array.from(shadowRef.current.querySelectorAll('fp-grid[data-grid]'))
              .map((el) => ({ el, id: el.getAttribute('data-grid') || '', spec: gridSpecs[el.getAttribute('data-grid') || ''] }))
              .filter((g) => g.id && g.spec)
              .map((g) => ({ el: g.el, id: g.id, spec: cleanGridSpec(g.spec) })),
      );
      setStatus('ready');
    } catch (err: any) {
      setError(err?.message || String(err));
      setStatus('error');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- place by its key
  }, [!!panel, pluginId, panelId, placeKey, kind]);

  useEffect(() => {
    void draw();
  }, [draw, revision]);

  // Files dropped on (or picked for) an <fp-drop>: the plugin may read them in that action.
  const dropOn = async (el: HTMLElement, e: DragEvent | null) => {
    const action = el.dataset.action;
    if (!action) return;
    const say = (m: string) => useToastStore.getState().addToast(m, 'warning');
    let files: { name: string; size: number; path: string; connection: string | null }[] = [];
    if (!e) {
      const extensions = String(el.getAttribute('accept') ?? '')
        .split(',')
        .map((x) => x.trim().replace(/^\./, ''))
        .filter(Boolean);
      const path = await invoke<string | null>('db_pick_file', { save: false, title: el.textContent?.trim() || 'Choose a file', extensions }).catch(() => null);
      if (!path) return;
      files = [{ name: path.split(/[\\/]/).pop() || path, size: 0, path, connection: null }];
    } else {
      const dt = e.dataTransfer;
      if (!dt) return;
      if (isOsFileDrag(dt)) {
        const entries = captureDrop(dt);
        if (!accepted(entries.map((x) => x.name), el.getAttribute('accept'))) return say(`Only ${el.getAttribute('accept')} here`);
        files = (await stageDrop(entries)).map((f) => ({ ...f, connection: null }));
      } else {
        // A file from the file pane.
        try {
          const { pane, entry } = JSON.parse(dt.getData('application/json') || '{}');
          if (!entry?.path) return;
          const fs = useFileSystemStore.getState();
          const connection = pane === 'local' ? (fs.leftConnectionId ?? null) : (useConnectionStore.getState().activeConnection?.connection_id ?? null);
          if (!accepted([entry.name], el.getAttribute('accept'))) return say(`Only ${el.getAttribute('accept')} here`);
          files = [{ name: entry.name, size: Number(entry.size) || 0, path: entry.path, connection }];
        } catch {
          return;
        }
      }
    }
    if (!files.length) return;
    const grants: Grant[] = files.map((f) => ({ connectionId: f.connection ?? 'local', path: f.path, kind: 'file' }));
    await performRef.current(action, { files }, el, grants);
  };

  // An action of a button, a text box (data-submit) or a grid, with the panel's inputs.
  performRef.current = async (action, extra, target, grants) => {
    const root = shadowRef.current;
    if (!root) return;
    // A right-click menu's element: values.context.
    extra = { ...actionExtra(target), ...extra };
    if (busyRef.current) {
      // data-while-busy (a Stop button): sent while another action runs; the panel is drawn
      // again when that one ends, not before.
      if (!target?.hasAttribute('data-while-busy')) return;
      target.setAttribute('data-busy', '');
      try {
        await sendPluginPanelAction(pluginId, panelId, action, { ...collectValues(root), ...extra }, place, kind, grants);
      } catch (err: any) {
        setError(err?.message || String(err));
      }
      return;
    }
    busyRef.current = true;
    setBusy(true);
    // The clicked button turns into a spinner; the others wait (but a Stop button, which now shows).
    const buttons = Array.from(root.querySelectorAll<HTMLElement>('[data-action]')).filter((b) => !b.hasAttribute('data-while-busy'));
    const busyRoot = root.querySelector<HTMLElement>('.fp-root');
    busyRoot?.setAttribute('data-busy', '');
    target?.setAttribute('data-busy', '');
    const wasDisabled = buttons.map((b) => b.hasAttribute('disabled'));
    buttons.forEach((b) => b.setAttribute('disabled', ''));
    try {
      afterAction(target, root);
      const redraw = await sendPluginPanelAction(pluginId, panelId, action, { ...collectValues(root), ...extra }, place, kind, grants);
      if (redraw) await draw();
      else {
        target?.removeAttribute('data-busy');
        busyRoot?.removeAttribute('data-busy');
        root.querySelectorAll('[data-while-busy][data-busy]').forEach((b) => b.removeAttribute('data-busy'));
        buttons.forEach((b, i) => !wasDisabled[i] && b.removeAttribute('disabled'));
      }
    } catch (err: any) {
      setError(err?.message || String(err));
      setStatus('error');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  // Buttons with data-action go to the plugin; links open in the browser.
  useEffect(() => {
    const host = hostRef.current;
    if (!host || status === 'error') return;
    const onClick = async (e: MouseEvent) => {
      const path = e.composedPath() as HTMLElement[];
      const link = path.find((el) => el instanceof HTMLAnchorElement) as HTMLAnchorElement | undefined;
      if (link) {
        e.preventDefault();
        const href = link.getAttribute('href') || '';
        if (/^https?:\/\//i.test(href)) openUrl(href).catch(() => {});
        return;
      }
      const target = path.find((el) => el instanceof HTMLElement && el.dataset?.action) as HTMLElement | undefined;
      // A list or a checkbox acts when it changes (below), not when clicked.
      if (!target || target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && (target.type === 'checkbox' || target.type === 'radio'))) return;
      e.preventDefault();
      await run(target);
    };
    const onChange = (e: Event) => {
      const target = e.composedPath()[0];
      if ((target instanceof HTMLSelectElement || target instanceof HTMLInputElement) && target.dataset.action) void run(target);
    };
    const onInput = (e: Event) => {
      const target = e.composedPath()[0];
      if (!(target instanceof HTMLInputElement) || !target.dataset.filter || !shadowRef.current) return;
      filters.current[target.dataset.filter] = target.value;
      applyFilter(shadowRef.current, target.dataset.filter, target.value);
    };
    const run = async (target: HTMLElement) => {
      const root = shadowRef.current;
      if (!root) return;
      if ((busyRef.current && !target.hasAttribute('data-while-busy')) || target.hasAttribute('disabled')) return;
      // Its fields are checked first (a primary button, data-check).
      if (checksBefore(target) && !checkFields(scopeOf(target, root.querySelector('.fp-root') ?? root))) return;
      // data-confirm="Clear everything?": asked first, in the app's own dialog.
      const question = target.dataset.confirm;
      if (question) {
        const ok = await useModalStore.getState().confirm(panel?.title || 'Are you sure?', question, {
          danger: target.classList.contains('danger'),
          confirmLabel: target.dataset.confirmLabel || target.textContent?.trim() || 'OK',
        });
        if (!ok) return;
      }
      await performRef.current(target.dataset.action!, {}, target);
    };
    // data-submit="run" on a text box: Enter in an input, Ctrl+Enter in a text area runs that action.
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.composedPath()[0];
      if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) || !target.dataset.submit || e.key !== 'Enter') return;
      if (target instanceof HTMLTextAreaElement && !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const root = shadowRef.current;
      if (root && !checkFields(scopeOf(target, root.querySelector('.fp-root') ?? root))) return;
      void performRef.current(target.dataset.submit, {}, target);
    };
    // A change event is not composed: it stays in the shadow root and never reaches the host element.
    const changes: EventTarget = host.shadowRoot ?? host;
    host.addEventListener('click', onClick);
    changes.addEventListener('change', onChange);
    host.addEventListener('input', onInput);
    host.addEventListener('keydown', onKeyDown);
    return () => {
      host.removeEventListener('click', onClick);
      changes.removeEventListener('change', onChange);
      host.removeEventListener('input', onInput);
      host.removeEventListener('keydown', onKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- place by its key
  }, [status, draw, pluginId, panelId, panel?.title, placeKey, kind]);

  // data-shortcut="ctrl+p" on a button: that key runs it (also from a code editor over the panel).
  const onShortcut = (e: React.KeyboardEvent) => {
    const root = shadowRef.current;
    if (!root || !(e.ctrlKey || e.metaKey || e.altKey || /^F\d+$/.test(e.key))) return;
    const combo = [e.ctrlKey || e.metaKey ? 'ctrl' : '', e.altKey ? 'alt' : '', e.shiftKey ? 'shift' : '', e.key.toLowerCase()].filter(Boolean).join('+');
    const target = Array.from(root.querySelectorAll<HTMLElement>('[data-shortcut][data-action]')).find((b) => (b.dataset.shortcut || '').toLowerCase().replace(/\s+/g, '') === combo);
    if (!target || target.hasAttribute('disabled')) return;
    e.preventDefault();
    e.stopPropagation();
    void performRef.current(target.dataset.action!, {}, target);
  };

  if (!panel && kind === 'folderView') return null;
  if (!panel) {
    return (
      <div className="flex-1 flex items-center justify-center p-8 text-text-muted text-[12px] text-center">
        This plugin panel is not available. The plugin may be off or failed to load (see Plugins in the sidebar).
      </div>
    );
  }

  if (kind === 'folderView') {
    // A bar: as tall as its content, no loading line; a problem in one line.
    return (
      <div className="shrink-0 border-b border-border">
        {status === 'error' && (
          <div role="alert" className="px-3 py-1.5 text-[11px] text-text-secondary flex items-center gap-2">
            <AlertTriangle size={12} className="shrink-0 text-accent-red" />
            <span className="truncate">{panel?.title}: {error}</span>
            <button type="button" onClick={() => { setStatus('loading'); void draw(); }} className="ml-auto shrink-0 text-[11px] font-semibold text-text-primary hover:underline bg-transparent border-none cursor-pointer">
              Try again
            </button>
          </div>
        )}
        <div ref={hostRef} aria-busy={busy} data-folder-view={panelId} style={accentVars} />
        {icons.map(({ el, name }, i) => createPortal(<PanelIcon name={name} size={14} fallback={NoIcon} />, el, `${i}-${name}`))}
      </div>
    );
  }

  return (
    <div ref={outerRef} className="relative flex-1 flex flex-col min-h-0" onKeyDown={onShortcut}>
      {status === 'error' && (
        <div role="alert" className="m-3 p-3 rounded-lg border border-accent-red/30 bg-accent-red/10 text-text-primary text-[12px] flex items-start gap-2">
          <AlertTriangle size={14} className="mt-0.5 shrink-0 text-accent-red" />
          <div className="flex-1 min-w-0">
            <div className="font-semibold">{panel?.title} could not be shown</div>
            <div className="mt-0.5 break-words text-text-secondary">{error}</div>
          </div>
          <button
            type="button"
            onClick={() => {
              setStatus('loading');
              void draw();
            }}
            className="flex items-center gap-1 text-[11px] font-semibold text-text-primary hover:underline bg-transparent border-none cursor-pointer"
          >
            <RefreshCw size={12} /> Try again
          </button>
        </div>
      )}
      {status === 'loading' && (
        <div className="flex items-center gap-2 p-4 text-[12px] text-text-muted">
          <Loader2 size={14} className="animate-spin" /> Loading {panel?.title}…
        </div>
      )}
      <div ref={hostRef} className="flex-1 overflow-auto" aria-busy={busy} style={accentVars} />
      {icons.map(({ el, name }, i) => createPortal(<PanelIcon name={name} size={16} fallback={NoIcon} />, el, `${i}-${name}`))}
      {outerRef.current &&
        codes.map(({ el, id, spec, initial }) => (
          <PluginCode key={`code-${id}`} el={el} container={outerRef.current!} spec={spec} initial={initial} onSubmit={(action) => void performRef.current(action, {})} />
        ))}
      {grids.map(({ el, id, spec }) =>
        createPortal(
          <PluginGrid
            spec={spec}
            storeKey={`${pluginId}:${panelId}:${placeKey}:${id}`}
            title={panel?.title || 'Plugin'}
            onAction={(action, values) => performRef.current(action, { ...values, grid: id })}
          />,
          el,
          `grid-${id}`,
        ),
      )}
    </div>
  );
}

/** An icon name FilePilot does not have: nothing, rather than a wrong picture. */
function NoIcon() {
  return null;
}
