import { X, Keyboard } from 'lucide-react';
import { ShortcutList } from './settings/KeyboardTab';

interface ShortcutsModalProps {
  onClose: () => void;
}

/** Every keyboard shortcut (? or F1). Also in Settings → Keyboard shortcuts. */
export function ShortcutsModal({ onClose }: ShortcutsModalProps) {
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="shortcuts-title" className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />

      <div className="relative w-full max-w-2xl h-[min(640px,calc(100vh-2rem-var(--titlebar-h,0px)))] bg-surface-1 border border-border rounded-2xl shadow-2xl overflow-hidden flex flex-col animate-fade-in text-xs">
        <div className="flex items-center justify-between gap-4 px-5 py-4 border-b border-border shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-lg bg-brand-500/12 flex items-center justify-center shrink-0" aria-hidden>
              <Keyboard size={16} className="text-[#00b857]" />
            </span>
            <div className="min-w-0">
              <h2 id="shortcuts-title" className="text-sm font-bold text-text-primary">
                Keyboard shortcuts
              </h2>
              <p className="text-[11px] text-text-secondary">
                Tab moves between controls, F6 between parts of the window, Shift+F10 opens a menu.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close"
            title="Close (Esc)"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-surface-hover text-text-secondary hover:text-text-primary transition-colors border-none bg-transparent cursor-pointer shrink-0"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-5 text-left">
          <ShortcutList autoFocusSearch headingLevel={3} />
        </div>
      </div>
    </div>
  );
}
