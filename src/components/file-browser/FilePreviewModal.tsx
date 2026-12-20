/**
 * A file shown large: an image to fit the window (click for its actual
 * size), or the start of a text file. Escape closes it.
 */
import { useEffect, useState } from 'react';
import { Check, Copy, FileText, Image as ImageIcon, Maximize, Minimize, X } from 'lucide-react';
import { formatBytes } from '../../lib/formatters';
import { kindLabel } from './propertiesView';

interface FilePreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  name: string;
  path: string;
  size?: number;
  contentType: 'image' | 'text' | 'unknown';
  content: string;
  /** An image's size in pixels, when known. */
  dimensions?: { width: number; height: number } | null;
  /** The text shown is only the start of the file. */
  truncated?: boolean;
}

/** Light and dark squares: what is transparent in an image shows as such. */
export const CHECKERBOARD = {
  backgroundColor: '#ffffff',
  backgroundImage:
    'linear-gradient(45deg, #e8ecec 25%, transparent 25%), linear-gradient(-45deg, #e8ecec 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e8ecec 75%), linear-gradient(-45deg, transparent 75%, #e8ecec 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0',
};

const toolButton =
  'h-8 px-2.5 rounded-[7px] border border-white/15 bg-white/5 hover:bg-white/10 text-white/85 hover:text-white text-[12px] font-semibold cursor-pointer inline-flex items-center gap-1.5 transition-colors';

export function FilePreviewModal({ isOpen, onClose, name, path, size, contentType, content, dimensions, truncated }: FilePreviewModalProps) {
  const [actualSize, setActualSize] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setActualSize(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const facts = [kindLabel(name, 'file'), size !== undefined ? formatBytes(size) : null, dimensions ? `${dimensions.width} × ${dimensions.height} px` : null]
    .filter(Boolean)
    .join(' · ');

  const copyPath = () => {
    void navigator.clipboard.writeText(path);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div role="dialog" aria-modal="true" aria-label={`Preview of ${name}`} className="fixed inset-0 z-[100] flex flex-col bg-[#05090c]/95 backdrop-blur-md animate-fade-in text-left">
      {/* What it is, and what you can do */}
      <div className="flex items-center gap-3 px-5 py-3 border-b border-white/10 shrink-0">
        <div className="w-9 h-9 rounded-[9px] bg-white/5 border border-white/10 text-white/70 shrink-0 flex items-center justify-center" aria-hidden>
          {contentType === 'image' ? <ImageIcon size={17} /> : <FileText size={17} />}
        </div>
        <div className="flex-1 min-w-0">
          <h3 className="m-0 text-[13.5px] font-bold text-white truncate" title={name}>
            {name}
          </h3>
          <p className="m-0 mt-0.5 text-[12px] text-white/55 truncate" title={path}>
            {facts}
          </p>
        </div>
        {contentType === 'image' && (
          <button type="button" onClick={() => setActualSize((v) => !v)} className={toolButton} title={actualSize ? 'Fit the window' : 'Show at actual size'}>
            {actualSize ? <Minimize size={13} /> : <Maximize size={13} />}
            {actualSize ? 'Fit' : 'Actual size'}
          </button>
        )}
        <button type="button" onClick={copyPath} className={toolButton} title={path}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? 'Copied' : 'Copy path'}
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close the preview"
          title="Close (Esc)"
          className="w-8 h-8 rounded-[7px] border border-white/15 bg-white/5 hover:bg-white/10 text-white/85 hover:text-white cursor-pointer flex items-center justify-center"
        >
          <X size={15} />
        </button>
      </div>

      {/* The file */}
      <div className={`flex-1 min-h-0 p-6 ${actualSize ? 'overflow-auto' : 'flex items-center justify-center overflow-hidden'}`} onClick={(e) => e.target === e.currentTarget && onClose()}>
        {contentType === 'image' ? (
          <img
            src={content}
            alt={name}
            onClick={() => setActualSize((v) => !v)}
            style={CHECKERBOARD}
            className={`rounded-[6px] shadow-2xl select-none ${actualSize ? 'max-w-none m-auto cursor-zoom-out' : 'max-w-full max-h-full object-contain cursor-zoom-in'}`}
          />
        ) : contentType === 'text' ? (
          <div className="w-full max-w-5xl max-h-full mx-auto bg-surface-1 border border-border rounded-[10px] overflow-hidden flex flex-col">
            {truncated && (
              <div className="px-4 py-2 bg-surface-2 border-b border-border text-[11.5px] text-text-secondary shrink-0">
                The start of the file (10,000 characters). Open it in the editor to see all of it.
              </div>
            )}
            <pre className="min-h-0 overflow-auto p-4 m-0 font-mono text-[12px] text-text-primary leading-relaxed whitespace-pre-wrap select-text">
              {content}
            </pre>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 text-white/50 select-none">
            <FileText size={40} />
            <span className="text-[12.5px]">No preview for this kind of file.</span>
          </div>
        )}
      </div>
    </div>
  );
}
