import { useEffect, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { Loader2, Puzzle } from 'lucide-react';
import type { RemoteEntry } from '../../types/file';
import { renderPluginPreview } from '../../lib/pluginBridge';
import type { RegisteredPreview } from '../../stores/pluginStore';

// Same rules as plugin panels: no scripts, handlers, frames, forms or objects.
const PURIFY_CONFIG = {
  FORBID_TAGS: ['form', 'iframe', 'frame', 'object', 'embed', 'base', 'meta', 'link', 'script'],
  FORBID_ATTR: ['action', 'formaction', 'target', 'srcset', 'ping'],
  ADD_TAGS: ['style'],
};

const BASE_STYLE = `
  :host { all: initial; display: block; font-family: Inter, system-ui, sans-serif; font-size: 12px; color: #1e293b; background: #ffffff; }
  .fp-root { padding: 8px; overflow: auto; max-height: 360px; }
  table { border-collapse: collapse; }
  td, th { border: 1px solid #e2e8f0; padding: 2px 6px; text-align: left; }
`;

/** A file preview drawn by a plugin (in a shadow root, sanitised). */
export function PluginPreviewBox({ preview, entry, connectionId }: { preview: RegisteredPreview; entry: RemoteEntry; connectionId: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const shadowRef = useRef<ShadowRoot | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setState('loading');
    renderPluginPreview(preview.pluginId, preview.id, { name: entry.name, path: entry.path, size: entry.size }, connectionId === 'local' ? null : connectionId)
      .then((html) => {
        if (!alive || !hostRef.current) return;
        if (!shadowRef.current) shadowRef.current = hostRef.current.attachShadow({ mode: 'open' });
        shadowRef.current.innerHTML = `<style>${BASE_STYLE}</style><div class="fp-root">${DOMPurify.sanitize(String(html), PURIFY_CONFIG)}</div>`;
        setState('ready');
      })
      .catch((err) => {
        if (!alive) return;
        setError(err instanceof Error ? err.message : String(err));
        setState('error');
      });
    return () => {
      alive = false;
    };
  }, [preview.pluginId, preview.id, entry.path, entry.size, entry.name, connectionId]);

  return (
    <section aria-label={`${preview.title ?? 'Preview'} by ${preview.pluginName}`} className="space-y-1.5">
      <h3 className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-text-muted">
        <Puzzle size={11} aria-hidden /> {preview.title ?? 'Preview'} · {preview.pluginName}
      </h3>
      {state === 'loading' && (
        <div className="flex items-center gap-1.5 text-[11px] text-text-muted">
          <Loader2 size={12} className="animate-spin" aria-hidden /> Loading…
        </div>
      )}
      {state === 'error' && <p className="text-[11px] text-accent-red break-words">{error}</p>}
      <div ref={hostRef} className={`rounded border border-border overflow-hidden ${state === 'ready' ? '' : 'hidden'}`} />
    </section>
  );
}
