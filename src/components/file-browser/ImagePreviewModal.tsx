import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Image as ImageIcon, Loader2, Maximize, Minimize, X } from 'lucide-react';
import * as api from '../../lib/tauri-api';
import { formatBytes } from '../../lib/formatters';
import { CHECKERBOARD } from './FilePreviewModal';

export interface ImageItem {
  path: string;
  name: string;
  size?: number | null;
}

interface ImagePreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  connectionId: string;
  filePath: string;
  fileName: string;
  fileSize?: number | null;
  /** The pictures of the folder, in order: ← and → step through them. */
  siblings?: ImageItem[];
}

/** Larger images are not loaded into memory for a preview. */
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
/** Pictures kept loaded, for stepping back and forth without waiting. */
const KEEP = 8;

export const IMAGE_NAME = /\.(png|jpe?g|gif|webp|svg|ico|bmp|avif)$/i;

function imageMime(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() || 'png';
  switch (ext) {
    case 'svg':
      return 'image/svg+xml';
    case 'jpg':
      return 'image/jpeg';
    case 'ico':
      return 'image/x-icon';
    default:
      return `image/${ext}`;
  }
}

type Loaded = { src: string } | { error: string };

/**
 * A picture, large, with the folder's other pictures a key press away
 * (← → Home End), and Fit or Actual size.
 */
export function ImagePreviewModal({ isOpen, onClose, connectionId, filePath, fileName, fileSize, siblings }: ImagePreviewModalProps) {
  const list: ImageItem[] = siblings && siblings.some((s) => s.path === filePath) ? siblings : [{ path: filePath, name: fileName, size: fileSize }];
  const [index, setIndex] = useState(() => Math.max(0, list.findIndex((s) => s.path === filePath)));
  const [loaded, setLoaded] = useState<Record<string, Loaded>>({});
  const [actual, setActual] = useState(false);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const order = useRef<string[]>([]);
  const pending = useRef(new Set<string>());

  const current = list[Math.min(index, list.length - 1)];

  const load = useCallback(
    (item: ImageItem | undefined) => {
      if (!item || loaded[item.path] || pending.current.has(item.path)) return;
      if (item.size != null && item.size > MAX_IMAGE_BYTES) {
        setLoaded((l) => ({ ...l, [item.path]: { error: `The image is too large to preview (${Math.round(item.size! / 1024 / 1024)} MB).` } }));
        return;
      }
      pending.current.add(item.path);
      api
        .readFileBinary(connectionId, item.path)
        .then((b64) => ({ src: `data:${imageMime(item.name)};base64,${b64}` }) as Loaded)
        .catch((e) => ({ error: String(e) }) as Loaded)
        .then((result) => {
          pending.current.delete(item.path);
          order.current = [...order.current.filter((p) => p !== item.path), item.path];
          setLoaded((l) => {
            const next = { ...l, [item.path]: result };
            // Only the most recent few stay in memory.
            for (const old of order.current.slice(0, Math.max(0, order.current.length - KEEP))) delete next[old];
            order.current = order.current.slice(-KEEP);
            return next;
          });
        });
    },
    [connectionId, loaded]
  );

  // This picture, then its neighbours ahead of time.
  useEffect(() => {
    if (!isOpen || !current) return;
    setDims(null);
    load(current);
    load(list[index + 1]);
    load(list[index - 1]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, index, current?.path]);

  const go = useCallback((to: number) => setIndex(Math.max(0, Math.min(list.length - 1, to))), [list.length]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const keys: Record<string, () => void> = {
        Escape: onClose,
        ArrowLeft: () => go(index - 1),
        ArrowRight: () => go(index + 1),
        Home: () => go(0),
        End: () => go(list.length - 1),
      };
      const act = keys[e.key];
      if (!act) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      act();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isOpen, index, list.length, go, onClose]);

  if (!isOpen || !current) return null;
  const shown = loaded[current.path];
  const many = list.length > 1;
  const navButton = 'absolute top-1/2 -translate-y-1/2 z-10 w-10 h-10 rounded-full inline-flex items-center justify-center bg-black/45 hover:bg-black/65 text-white border-none cursor-pointer disabled:opacity-0 disabled:pointer-events-none backdrop-blur-sm';

  return (
    <div role="dialog" aria-modal="true" aria-label={`Picture: ${current.name}`} className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={onClose} />
      <div className="relative flex flex-col w-full max-w-5xl h-[min(88vh,900px)] bg-surface-1 border border-border rounded-xl overflow-hidden shadow-2xl">
        <div className="flex items-center gap-3 px-4 h-11 bg-surface-2 border-b border-border shrink-0">
          <ImageIcon size={14} className="text-brand-500 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="text-[12.5px] font-semibold text-text-primary truncate" title={current.path}>
              {current.name}
            </p>
          </div>
          <span className="text-[11.5px] text-text-muted tabular-nums shrink-0">
            {[dims ? `${dims.w} × ${dims.h}` : null, current.size != null ? formatBytes(current.size) : null].filter(Boolean).join(' · ')}
          </span>
          {many && (
            <span className="text-[11.5px] text-text-secondary tabular-nums shrink-0" aria-live="polite">
              {index + 1} / {list.length}
            </span>
          )}
          <button
            type="button"
            onClick={() => setActual(!actual)}
            title={actual ? 'Fit to the window' : 'Actual size'}
            aria-label={actual ? 'Fit to the window' : 'Actual size'}
            className="w-7 h-7 rounded-md inline-flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover bg-transparent border-none cursor-pointer"
          >
            {actual ? <Minimize size={14} /> : <Maximize size={14} />}
          </button>
          <button
            type="button"
            aria-label="Close"
            title="Close (Esc)"
            onClick={onClose}
            className="w-7 h-7 rounded-md inline-flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover bg-transparent border-none cursor-pointer"
          >
            <X size={15} />
          </button>
        </div>

        <div className="relative flex-1 min-h-0">
          {many && (
            <>
              <button type="button" aria-label="Previous picture (←)" title="Previous (←)" disabled={index === 0} onClick={() => go(index - 1)} className={`${navButton} left-3`}>
                <ChevronLeft size={20} />
              </button>
              <button
                type="button"
                aria-label="Next picture (→)"
                title="Next (→)"
                disabled={index === list.length - 1}
                onClick={() => go(index + 1)}
                className={`${navButton} right-3`}
              >
                <ChevronRight size={20} />
              </button>
            </>
          )}
          <div className="absolute inset-0 overflow-auto flex items-center-safe justify-center-safe p-6" style={CHECKERBOARD}>
            {!shown ? (
              <div className="flex flex-col items-center gap-2 text-[#5b6b73]">
                <Loader2 size={22} className="animate-spin text-brand-500" />
                <span className="text-xs">Loading the picture…</span>
              </div>
            ) : 'error' in shown ? (
              <div className="text-center p-6 rounded-lg bg-white/90">
                <span className="text-xs text-accent-red block font-semibold mb-1">The picture could not be shown</span>
                <span className="text-[11px] text-[#5b6b73] block max-w-sm break-words">{shown.error}</span>
              </div>
            ) : (
              <img
                key={current.path}
                src={shown.src}
                alt={current.name}
                onLoad={(e) => setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                className={`select-none animate-fade-in shadow-lg ${actual ? 'max-w-none' : 'max-w-full max-h-full object-contain'}`}
                draggable={false}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
