import { X, FileText, Image as ImageIcon } from 'lucide-react';
import { formatBytes } from '../../lib/formatters';

interface FilePreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  name: string;
  path: string;
  size?: number;
  contentType: 'image' | 'text' | 'unknown';
  content: string;
}

export function FilePreviewModal({
  isOpen,
  onClose,
  name,
  path,
  size,
  contentType,
  content,
}: FilePreviewModalProps) {
  if (!isOpen) return null;

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-[100] flex flex-col bg-black/90 backdrop-blur-md text-text-primary p-4 animate-fade-in select-text text-xs">
      
      {/* Lightbox Header */}
      <div className="flex items-center justify-between border-b border-white/10 pb-3 mb-4 shrink-0">
        <div className="flex items-center gap-2 text-left">
          <div className="p-1.5 rounded bg-white/5 text-brand-400">
            {contentType === 'image' ? <ImageIcon size={16} /> : <FileText size={16} />}
          </div>
          <div>
            <h3 className="font-bold text-sm text-white select-all">{name}</h3>
            <p className="text-[11px] text-white/50 select-all mt-0.5">{path} {size !== undefined && `• ${formatBytes(size)}`}</p>
          </div>
        </div>
        
        <div className="flex items-center gap-3">
          <button
            onClick={onClose}
            className="p-1.5 rounded-full bg-white/5 hover:bg-white/10 text-white/70 hover:text-white transition-all border-none cursor-pointer"
            title="Close Lightbox"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Main Lightbox Body (Responsive Centered Container) */}
      <div className="flex-1 min-h-0 flex items-center justify-center p-2">
        {contentType === 'image' ? (
          <div className="relative max-w-full max-h-[80vh] flex items-center justify-center bg-white/[0.02] p-2 rounded-lg border border-white/5 shadow-2xl">
            <img
              src={content}
              alt={name}
              className="max-w-full max-h-[75vh] object-contain rounded select-none pointer-events-none"
            />
          </div>
        ) : contentType === 'text' ? (
          <div className="w-full h-full max-w-5xl bg-surface-2 border border-border rounded-lg overflow-hidden flex flex-col text-left">
            <div className="px-3 py-1.5 bg-surface-3 border-b border-border text-[11px] font-bold text-text-muted uppercase tracking-wider shrink-0 select-none">
              Source File Content
            </div>
            <pre className="flex-1 overflow-auto p-4 m-0 font-mono text-[11px] text-text-primary leading-relaxed whitespace-pre-wrap select-text selection:bg-brand-500/30">
              {content}
            </pre>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 text-white/40 select-none">
            <FileText size={48} />
            <span>No visual preview available for this format.</span>
          </div>
        )}
      </div>
    </div>
  );
}
