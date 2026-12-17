import { useState, useEffect } from 'react';
import { X, Loader2, Eye, FileText, Image as ImageIcon, File, Maximize2 } from 'lucide-react';
import type { RemoteEntry } from '../../types/file';
import * as api from '../../lib/tauri-api';
import { FilePreviewModal } from './FilePreviewModal';
import { usePluginStore } from '../../stores/pluginStore';
import { PluginPreviewBox } from '../plugins/PluginPreviewBox';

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

    // Files are read whole, so very large ones are not previewed.
    const MAX_TEXT = 2 * 1024 * 1024;
    const MAX_IMAGE = 25 * 1024 * 1024;
    const size = entry.size || 0;
    if ((isText && size > MAX_TEXT) || (isImage && size > MAX_IMAGE)) {
      setLoading(false);
      setError('File is too large to preview. Open it in the editor or download it instead.');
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

  return (
    <div className="w-64 border-l border-border bg-surface-2 flex flex-col h-full overflow-hidden select-text text-xs">
      {/* Sidebar Header */}
      <div className="flex items-center justify-between px-3 py-2 bg-surface-3 border-b border-border shrink-0">
        <h2 className="m-0 text-xs font-semibold text-text-primary flex items-center gap-1.5">
          <Eye size={12} className="text-[#00b857]" aria-hidden />
          <span>File Preview</span>
        </h2>
        <button aria-label="Close preview"
          onClick={onClose}
          className="p-0.5 rounded hover:bg-surface-hover text-text-muted hover:text-text-primary transition-colors border-none bg-transparent cursor-pointer"
        >
          <X size={13} />
        </button>
      </div>

      {/* Preview Container */}
      <div tabIndex={0} role="region" aria-label={`Preview of ${entry.name}`} className="flex-1 overflow-y-auto p-3 flex flex-col gap-3 min-h-0">
        {/* Visual Preview Box */}
        <div className="relative group bg-surface-3 border border-border/60 flex items-center justify-center p-3 overflow-hidden min-h-[140px] max-h-[220px] shrink-0">
          {loading ? (
            <div className="flex flex-col items-center gap-1.5 text-text-muted">
              <Loader2 size={18} className="animate-spin text-[#00b857]" />
              <span className="text-[11px]">Loading preview...</span>
            </div>
          ) : error ? (
            <div className="text-[11px] text-accent-red text-center px-2">
              <span>Preview failed:</span>
              <span className="block mt-1 font-mono break-all opacity-80">{error}</span>
            </div>
          ) : imgUrl ? (
            <img
              src={imgUrl}
              alt={entry.name}
              className="max-w-full max-h-[180px] object-contain shadow-sm"
            />
          ) : content ? (
            <div className="w-full h-[180px] overflow-hidden text-[11px] font-mono text-text-secondary select-text text-left leading-relaxed break-words bg-surface-0 p-2 border border-border/40">
              <pre className="m-0 whitespace-pre-wrap">{content}</pre>
            </div>
          ) : isDirectory ? (
            <div className="flex flex-col items-center gap-1 text-text-muted">
              <File size={28} className="text-[#00b857]" />
              <span className="font-semibold text-[11px]">Folder</span>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-1 text-text-muted">
              {isText ? (
                <FileText size={28} className="text-text-muted" />
              ) : isImage ? (
                <ImageIcon size={28} className="text-text-muted" />
              ) : (
                <File size={28} className="text-text-muted" />
              )}
              <span className="text-[11px] uppercase font-bold tracking-wider">{ext || 'unknown'}</span>
            </div>
          )}

          {/* Zoom Overlay Button */}
          {!loading && !error && (imgUrl || content) && (
            <button
              onClick={() => setIsModalOpen(true)}
              className="absolute bottom-2 right-2 p-1.5 rounded bg-brand-600 hover:bg-brand-700 text-white shadow-lg transition-all border-none cursor-pointer flex items-center justify-center gap-1 font-bold text-[11px]"
              title="Expand High-Res Preview"
            >
              <Maximize2 size={10} />
              <span>Expand</span>
            </button>
          )}
        </div>

        {/* Previews plugins draw for this kind of file */}
        {!isDirectory &&
          previews
            .filter((p) => p.extensions.map((e) => e.toLowerCase().replace(/^\./, '')).includes(ext))
            .map((p) => <PluginPreviewBox key={`${p.pluginId}/${p.id}`} preview={p} entry={entry} connectionId={connectionId} />)}

        {/* Metadata Details */}
        <div className="space-y-2 select-text text-left">
          <h3 className="font-bold text-text-primary text-[11px] uppercase tracking-wider text-text-muted">Properties</h3>
          
          <div className="space-y-1.5 font-mono text-[11px] text-text-secondary bg-surface-3/50 p-2 rounded border border-border/40">
            <div>
              <span className="text-text-muted block text-[11px] uppercase font-bold tracking-wide">Name:</span>
              <span className="text-text-primary break-all font-semibold font-sans">{entry.name}</span>
            </div>
            <div>
              <span className="text-text-muted block text-[11px] uppercase font-bold tracking-wide">Path:</span>
              <span className="break-all">{entry.path}</span>
            </div>
            {entry.size !== undefined && (
              <div>
                <span className="text-text-muted block text-[11px] uppercase font-bold tracking-wide">Size:</span>
                <span>{entry.size.toLocaleString()} bytes</span>
              </div>
            )}
            {entry.modified && (
              <div>
                <span className="text-text-muted block text-[11px] uppercase font-bold tracking-wide">Modified:</span>
                <span>{new Date(entry.modified).toLocaleString()}</span>
              </div>
            )}
            {entry.permissions && (
              <div>
                <span className="text-text-muted block text-[11px] uppercase font-bold tracking-wide">Permissions:</span>
                <span>{entry.permissions}</span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* High-Res File Preview Modal */}
      <FilePreviewModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        name={entry.name}
        path={entry.path}
        size={entry.size}
        contentType={isImage ? 'image' : isText ? 'text' : 'unknown'}
        content={imgUrl || content}
      />
    </div>
  );
}
