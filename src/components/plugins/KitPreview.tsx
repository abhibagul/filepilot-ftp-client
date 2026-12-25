/**
 * A part of the plugin kit, live: its HTML drawn as a plugin panel is (cleaned, in the kit's look, its parts
 * wired), with what onAction would get shown under it. Used by the kit's gallery.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { openUrl } from '@tauri-apps/plugin-opener';
import { collectValues, panelMarkup } from './panelMarkup';
import { actionExtra, afterAction, checkFields, checksBefore, enhancePanel, type PanelData } from './parts';
import { attachTips } from './panelTips';
import { PanelIcon } from './PluginParts';

const NoIcon = () => null;

export function KitPreview({ html, data, height, onAction }: { html: string; data?: PanelData; height?: number; onAction?: (line: string) => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const shadowRef = useRef<ShadowRoot | null>(null);
  const keep = useRef(new Map<string, unknown>());
  const [icons, setIcons] = useState<{ el: Element; name: string }[]>([]);
  const said = useRef(onAction);
  said.current = onAction;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const root = shadowRef.current ?? (shadowRef.current = host.attachShadow({ mode: 'open' }));
    root.innerHTML = panelMarkup(html);
    const scan = () => setIcons(Array.from(root.querySelectorAll('i[data-icon]')).map((el) => ({ el, name: el.getAttribute('data-icon') || '' })));
    const report = (action: string, extra: Record<string, unknown> = {}, target?: HTMLElement) => {
      afterAction(target, root);
      const values = { ...collectValues(root), ...actionExtra(target), ...extra };
      said.current?.(`onAction(${JSON.stringify(action)}, ${JSON.stringify(values)})`);
    };
    const undo = enhancePanel({
      root,
      host,
      data: data ?? {},
      keep: keep.current,
      act: (a, extra, target) => report(a, extra, target),
      copy: (t) => void navigator.clipboard?.writeText(t).catch(() => {}),
      iconsChanged: () => queueMicrotask(scan),
      drop: (el, e) => {
        const names = e?.dataTransfer ? Array.from(e.dataTransfer.files).map((f) => ({ name: f.name, size: f.size })) : [];
        report(el.dataset.action || 'drop', { files: names.length ? names : [{ name: 'picked.json', size: 0 }] }, el);
      },
    });
    const stopTips = attachTips(root);
    scan();
    const onClick = (e: MouseEvent) => {
      const path = e.composedPath() as HTMLElement[];
      const link = path.find((el) => el instanceof HTMLAnchorElement) as HTMLAnchorElement | undefined;
      if (link) {
        e.preventDefault();
        if (/^https?:\/\//i.test(link.getAttribute('href') || '')) openUrl(link.getAttribute('href')!).catch(() => {});
        return;
      }
      const target = path.find((el) => el instanceof HTMLElement && el.dataset?.action) as HTMLElement | undefined;
      if (!target || target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && (target.type === 'checkbox' || target.type === 'radio'))) return;
      e.preventDefault();
      if (checksBefore(target) && !checkFields(target.closest('fp-dialog, fp-popover, [data-form]') ?? root)) return;
      report(target.dataset.action!, {}, target);
    };
    const onKey = (e: KeyboardEvent) => {
      const t = e.composedPath()[0];
      if ((t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) && t.dataset.submit && e.key === 'Enter' && (t instanceof HTMLInputElement || e.ctrlKey)) {
        e.preventDefault();
        if (checkFields(t.closest('fp-dialog, fp-popover, [data-form]') ?? root)) report(t.dataset.submit, {}, t);
      }
    };
    const onChange = (e: Event) => {
      const t = e.composedPath()[0];
      if ((t instanceof HTMLSelectElement || t instanceof HTMLInputElement) && t.dataset.action) report(t.dataset.action, {}, t);
    };
    // A change event is not composed: it stays in the shadow root and never reaches the host element.
    const changes: EventTarget = host.shadowRoot ?? host;
    host.addEventListener('click', onClick);
    host.addEventListener('keydown', onKey);
    changes.addEventListener('change', onChange);
    return () => {
      undo();
      stopTips();
      host.removeEventListener('click', onClick);
      host.removeEventListener('keydown', onKey);
      changes.removeEventListener('change', onChange);
    };
  }, [html, data]);

  return (
    <>
      <div ref={hostRef} className="relative overflow-auto rounded-lg border border-border bg-surface-1" style={{ height: height ?? undefined, minHeight: 80 }} />
      {icons.map(({ el, name }, i) => createPortal(<PanelIcon name={name} size={15} fallback={NoIcon} />, el, `${i}-${name}`))}
    </>
  );
}
