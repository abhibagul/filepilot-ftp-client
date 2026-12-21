import { useState, useEffect } from 'react';
import { X, Loader2, Eye, FileText, Image as ImageIcon, File, Folder, Maximize2, Copy, Check } from 'lucide-react';
import type { RemoteEntry } from '../../types/file';
import * as api from '../../lib/tauri-api';
import { FilePreviewModal, CHECKERBOARD } from './FilePreviewModal';
import { formatBytes } from '../../lib/formatters';
import { kindLabel, octalOf } from './propertiesView';
import { usePluginStore } from '../../stores/pluginStore';
import { PluginPreviewBox } from '../plugins/PluginPreviewBox';
import { PluginActionButtons } from '../plugins/PluginActions';

interface PreviewSidebarProps {
  entry: RemoteEntry | null;
  connectionId: string;
  onClose: () => void;
}

export function PreviewSidebar({ entry, connectionId, onClose }: PreviewSidebarProps) {
  const [content, setContent] = useState<string>('');
  const [imgUrl, setImgUrl] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  
  // High-Res Lightbox Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [copied, setCopied] = useState(false);
  const previews = usePluginStore((s) => s.registeredPreviews);

  const getExtension = (name: string) => name.split('.').pop()?.toLowerCase() || '';

  useEffect(() => {
    if (!entry || entry.entry_type === 'directory') {
      setContent('');
      setImgUrl('');
      setError(null);
      return;
    }

    const ext = getExtension(entry.name);
    const isText = ['txt', 'rs', 'ts', 'js', 'jsx', 'tsx', 'json', 'md', 'toml', 'yaml', 'yml', 'xml', 'css', 'html', 'sh', 'bat', 'conf', 'ini', 'log'].includes(ext);
    const isImage = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'svg'].includes(ext);

    setContent('');
    setImgUrl('');
    setError(null);
    setIsModalOpen(false);
    setDimensions(null);
    setTruncated(false);

    // Files are read whole, so very large ones are not previewed.
    const MAX_TEXT = 2 * 1024 * 1024;
    const MAX_IMAGE = 25 * 1024 * 1024;
    const size = entry.size || 0;
    if ((isText && size > MAX_TEXT) || (isImage && size > MAX_IMAGE)) {
      setLoading(false);
      setError('Too large to preview. Open it in the editor or download it.');
      return;
    }

    // Selection can change before a read finishes: ignore stale results.
    let cancelled = false;

    if (isText) {
      setLoading(true);
      // Read text content
      api.readFileContent(connectionId, entry.path)
        .then((val) => {
          if (cancelled) return;
          setContent(val.slice(0, 10000)); // Limit to first 10k chars for preview performance
          setTruncated(val.length > 10000);
          setLoading(false);
        })
        .catch((err) => {
          if (cancelled) return;
          setError(String(err));
          setLoading(false);
        });
    } else if (isImage) {
      setLoading(true);
      // Read binary base64
      api.readFileBinary(connectionId, entry.path)
        .then((b64) => {
          if (cancelled) return;
          const mime = ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' ? 'image/jpeg' : ext === 'ico' ? 'image/x-icon' : `image/${ext}`;
          setImgUrl(`data:${mime};base64,${b64}`);
          setLoading(false);
        })
        .catch((err) => {
          if (cancelled) return;
          setError(String(err));
          setLoading(false);
        });
    } else {
      setLoading(false);
    }
    return () => {
      cancelled = true;
    };
  }, [entry, connectionId]);

  if (!entry) return null;

  const ext = getExtension(entry.name);
  const isDirectory = entry.entry_type === 'directory';

  const isText = ['txt', 'rs', 'ts', 'js', 'jsx', 'tsx', 'json', 'md', 'toml', 'yaml', 'yml', 'xml', 'css', 'html', 'sh', 'bat', 'conf', 'ini', 'log'].includes(ext);
  const isImage = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'svg'].includes(ext);
  const canExpand = !loading && !error && !!(imgUrl || content);
  const octal = octalOf(entry.permissions);
  const folder = entry.path.replace(/[/\\][^/\\]*$/, '') || entry.path;
  const shortFolder = folder.length > 34 ? `${folder.slice(0, 12)}…${folder.slice(-20)}` : folder;
  const facts = [kindLabel(entry.name, entry.entry_type), !isDirectory && entry.size != null ? formatBytes(entry.size) : null, dimensions ? `${dimensions.width} × ${dimensions.height}` : null]
    .filter(Boolean)
    .join(' · ');

  const copyPath = () => {
    void navigator.clipboard.writeText(entry.path);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div data-exit="collapse-x" className="fp-expand-x w-64 border-l border-border bg-surface-1 flex flex-col h-full overflow-hidden select-text text-xs text-left">
      <div className="flex items-center justify-between h-9 px-3 border-b border-border shrink-0">
        <h2 className="m-0 text-[12px] font-semibold text-text-primary flex items-center gap-1.5">
          <Eye size={13} className="text-text-muted" aria-hidden />
          Preview
        </h2>
        <button
          type="button"
          aria-label="Close preview"
          onClick={onClose}
          className="w-6 h-6 rounded-[6px] flex items-center justify-center hover:bg-surface-hover text-text-muted hover:text-text-primary border-none bg-transparent cursor-pointer"
        >
          <X size={13} />
        </button>
      </div>

      <div tabIndex={0} role="region" aria-label={`Preview of ${entry.name}`} className="flex-1 overflow-y-auto p-3 flex flex-col gap-3 min-h-0">
        {/* The picture or the start of the text; a click shows it large */}
        <div
          className={`relative group rounded-[9px] border border-border overflow-hidden min-h-[150px] max-h-[220px] shrink-0 flex items-center justify-center ${
            imgUrl ? '' : 'bg-surface-2'
          } ${canExpand ? 'cursor-zoom-in' : ''}`}
          style={imgUrl && !loading && !error ? CHECKERBOARD : undefined}
          onClick={() => canExpand && setIsModalOpen(true)}
        >
          {loading ? (
            <div className="flex flex-col items-center gap-1.5 text-text-muted">
              <Loader2 size={18} className="animate-spin" />
              <span className="text-[11.5px]">Loading preview…</span>
            </div>
          ) : error ? (
            <div className="text-[11.5px] text-text-secondary text-center px-3">
              <span className="font-semibold text-text-primary">No preview</span>
              <span className="block mt-1 break-words">{error}</span>
            </div>
          ) : imgUrl ? (
            <img
              src={imgUrl}
              alt={entry.name}
              onLoad={(e) => setDimensions({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
              className="max-w-full max-h-[200px] object-contain p-2"
            />
          ) : content ? (
            <pre className="m-0 w-full h-[200px] overflow-hidden p-2.5 text-[11px] font-mono text-text-secondary leading-relaxed whitespace-pre-wrap break-words">{content}</pre>
          ) : (
            <div className="flex flex-col items-center gap-1.5 text-text-muted">
              {isDirectory ? <Folder size={30} /> : isText ? <FileText size={30} /> : isImage ? <ImageIcon size={30} /> : <File size={30} />}
              <span className="text-[11.5px]">{isDirectory ? 'Folder' : 'No preview for this kind of file'}</span>
            </div>
          )}

          {canExpand && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsModalOpen(true);
              }}
              aria-label="Show it large"
              title="Show it large"
              className="absolute top-2 right-2 w-7 h-7 rounded-[7px] bg-surface-1/90 border border-border text-text-secondary hover:text-text-primary shadow-sm cursor-pointer flex items-center justify-center opacity-80 group-hover:opacity-100 transition-opacity"
            >
              <Maximize2 size={12} />
            </button>
          )}
        </div>

        {/* Previews plugins draw for this kind of file */}
        {!isDirectory &&
          previews
            .filter((p) => p.extensions.map((e) => e.toLowerCase().replace(/^\./, '')).includes(ext))
            .map((p) => <PluginPreviewBox key={`${p.pluginId}/${p.id}`} preview={p} entry={entry} connectionId={connectionId} />)}

        {/* What it is */}
        <div>
          <h3 className="m-0 text-[12.5px] font-semibold text-text-primary break-all leading-snug">{entry.name}</h3>
          <p className="m-0 mt-0.5 text-[11.5px] text-text-secondary">{facts}</p>
        </div>

        {/* What plugins can do with it */}
        <PluginActionButtons
          files={[{ name: entry.name, path: entry.path, isDir: entry.entry_type === 'directory', size: entry.size ?? 0 }]}
          connectionId={connectionId === 'local' ? null : connectionId}
        />

        <dl className="m-0 text-[11.5px]">
          {entry.modified && (
            <div className="flex justify-between gap-3 py-1.5 border-t border-border/60">
              <dt className="text-text-muted">Modified</dt>
              <dd className="m-0 text-text-primary text-right">{new Date(entry.modified).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</dd>
            </div>
          )}
          {entry.permissions && (
            <div className="flex justify-between gap-3 py-1.5 border-t border-border/60">
              <dt className="text-text-muted">Permissions</dt>
              <dd className="m-0 text-text-primary text-right">
                <span className="font-mono">{entry.permissions}</span>
                {octal && <span className="ml-1.5 text-text-muted font-mono">{octal}</span>}
              </dd>
            </div>
          )}
          <div className="py-1.5 border-t border-border/60">
            <div className="flex items-center justify-between gap-2">
              <dt className="text-text-muted">Folder</dt>
              <button
                type="button"
                onClick={copyPath}
                title={entry.path}
                className="inline-flex items-center gap-1 h-6 px-1.5 rounded-[6px] border border-border bg-surface-1 text-[11px] font-semibold text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer"
              >
                {copied ? <Check size={11} /> : <Copy size={11} />}
                {copied ? 'Copied' : 'Copy path'}
              </button>
            </div>
            <dd className="m-0 mt-1 font-mono text-[11px] text-text-secondary break-all" title={folder}>
              {shortFolder}
            </dd>
          </div>
        </dl>
      </div>

      <FilePreviewModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        name={entry.name}
        path={entry.path}
        size={entry.size}
        contentType={isImage ? 'image' : isText ? 'text' : 'unknown'}
        content={imgUrl || content}
        dimensions={dimensions}
        truncated={truncated}
      />
    </div>
  );
}
