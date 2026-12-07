import { useCallback, useEffect, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Loader2, AlertTriangle, RefreshCw } from 'lucide-react';
import { usePluginStore, renderPluginPanel, sendPluginPanelAction } from '../../stores/pluginStore';
import type { FileSystemTab } from '../../stores/fileSystemStore';

interface PluginPanelTabPaneProps {
  tab: FileSystemTab;
}

// Plugin HTML is shown only after this: no scripts, event handlers, frames,
// forms or embedded objects. Buttons work through data-action (see the docs).
const PURIFY_CONFIG = {
  FORBID_TAGS: ['form', 'iframe', 'frame', 'object', 'embed', 'base', 'meta', 'link', 'script'],
  FORBID_ATTR: ['action', 'formaction', 'target', 'srcset', 'ping'],
  ALLOW_DATA_ATTR: true,
  ADD_TAGS: ['style'],
};

const BASE_STYLE = `
  :host { all: initial; display: block; min-height: 100%; background: #ffffff; font-family: Inter, system-ui, sans-serif; font-size: 13px; color: #1e293b; }
  .fp-root { padding: 0; }
  button { cursor: pointer; font: inherit; }
  button[disabled] { opacity: .6; cursor: default; }
  a { color: #4f46e5; }
`;

function collectValues(root: ShadowRoot): Record<string, string | boolean> {
  const values: Record<string, string | boolean> = {};
  root.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input[name], select[name], textarea[name]').forEach((el) => {
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
      if (el.type === 'checkbox') values[el.name] = el.checked;
      else if (el.checked) values[el.name] = el.value;
    } else {
      values[el.name] = el.value;
    }
  });
  return values;
}

export function PluginPanelTabPane({ tab }: PluginPanelTabPaneProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const shadowRef = useRef<ShadowRoot | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const pluginId = tab.pluginId || '';
  const panelId = tab.pluginPanelId || '';
  const panel = usePluginStore((s) => s.registeredPanels.find((p) => p.pluginId === pluginId && p.id === panelId));
  const revision = usePluginStore((s) => s.panelRevisions[`${pluginId}:${panelId}`] || 0);

  const draw = useCallback(async () => {
    const host = hostRef.current;
    if (!host || !panel) return;
    if (!shadowRef.current) shadowRef.current = host.attachShadow({ mode: 'open' });
    try {
      const html = await renderPluginPanel(pluginId, panelId);
      const clean = DOMPurify.sanitize(html, PURIFY_CONFIG) as string;
      shadowRef.current.innerHTML = `<style>${BASE_STYLE}</style><div class="fp-root">${clean}</div>`;
      setStatus('ready');
    } catch (err: any) {
      setError(err?.message || String(err));
      setStatus('error');
    }
  }, [panel, pluginId, panelId]);

  useEffect(() => {
    draw();
  }, [draw, revision]);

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
      if (!target || !shadowRef.current) return;
      e.preventDefault();
      if (busy) return;
      setBusy(true);
      try {
        const redraw = await sendPluginPanelAction(pluginId, panelId, target.dataset.action!, collectValues(shadowRef.current));
        if (redraw) await draw();
      } catch (err: any) {
        setError(err?.message || String(err));
        setStatus('error');
      } finally {
        setBusy(false);
      }
    };
    host.addEventListener('click', onClick);
    return () => host.removeEventListener('click', onClick);
  }, [status, busy, draw, pluginId, panelId]);

  if (!panel) {
    return (
      <div className="flex-1 flex items-center justify-center p-8 bg-surface-0 text-text-tertiary text-[12px] text-center">
        This plugin panel is not available. The plugin may be disabled or failed to load (see Settings → Plugins).
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0" style={{ background: '#ffffff' }}>
      {status === 'error' && (
        <div className="m-4 p-3 rounded-lg border border-red-200 bg-red-50 text-red-700 text-[12px] flex items-start gap-2">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <div className="flex-1">
            <div className="font-semibold">{panel.title} could not be shown</div>
            <div className="mt-0.5 break-words">{error}</div>
          </div>
          <button
            onClick={() => {
              setStatus('loading');
              draw();
            }}
            className="flex items-center gap-1 text-[11px] font-semibold hover:underline"
          >
            <RefreshCw size={12} /> Retry
          </button>
        </div>
      )}
      {status === 'loading' && (
        <div className="flex items-center gap-2 p-4 text-[12px] text-slate-500">
          <Loader2 size={14} className="animate-spin" /> Loading {panel.title}…
        </div>
      )}
      <div ref={hostRef} className="flex-1 overflow-auto" aria-busy={busy} />
    </div>
  );
}
