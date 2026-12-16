import { X, Keyboard } from 'lucide-react';

interface ShortcutsModalProps {
  onClose: () => void;
}

export function ShortcutsModal({ onClose }: ShortcutsModalProps) {
  const shortcutList = [
    { keys: ['Ctrl', 'Shift', 'P'], desc: 'Open Command Palette' },
    { keys: ['Ctrl', 'P'], desc: 'Open Quick File Search / Switcher' },
    { keys: ['Ctrl', 'Alt', 'P'], desc: 'Toggle selected file preview sidebar' },
    { keys: ['Ctrl', 'N'], desc: 'Open New Connection panel' },
    { keys: ['Ctrl', 'S'], desc: 'Open Settings panel' },
    { keys: ['Ctrl', 'B'], desc: 'Show or hide the sidebar panel' },
    { keys: ['Ctrl', 'T'], desc: 'New tab' },
    { keys: ['Ctrl', 'W'], desc: 'Close tab (middle-click a tab works too)' },
    { keys: ['Ctrl', 'Tab'], desc: 'Next tab (with Shift: previous)' },
    { keys: ['Ctrl', 'Shift', 'PgUp/PgDn'], desc: 'Move the tab left or right' },
    { keys: ['Ctrl', 'F'], desc: 'Search current workspace files' },
    { keys: ['Ctrl', 'R'], desc: 'Refresh directory lists' },
    { keys: ['Tab'], desc: 'Switch focus between Local and Remote file lists' },
    { keys: ['?'], desc: 'Toggle keyboard shortcuts menu (this panel)' },
    { keys: ['Esc'], desc: 'Close any active overlay modal' },
  ];

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />

      {/* Modal */}
      <div className="relative w-full max-w-sm bg-surface-1 border border-border rounded-xl shadow-2xl overflow-hidden flex flex-col animate-fade-in text-xs">
        
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border/80 bg-surface-2 shrink-0">
          <span className="font-bold text-text-primary text-xs uppercase tracking-wider flex items-center gap-1.5 select-none">
            <Keyboard size={14} className="text-brand-400" />
            <span>Keyboard Shortcuts</span>
          </span>
          <button aria-label="Close"
            onClick={onClose}
            className="p-1 rounded hover:bg-surface-hover text-text-muted hover:text-text-primary transition-colors border-none bg-transparent cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3 max-h-[300px]">
          <p className="text-[11px] text-text-muted select-none text-left">
            Use these keyboard hotkeys to navigate the FilePilot client interface with maximum efficiency.
          </p>

          <div className="space-y-2">
            {shortcutList.map((item, idx) => (
              <div key={idx} className="flex items-center justify-between py-1 border-b border-border/30 last:border-none text-left">
                <span className="text-text-secondary font-medium select-none">{item.desc}</span>
                <div className="flex gap-1">
                  {item.keys.map((key, kidx) => (
                    <kbd
                      key={kidx}
                      className="px-1.5 py-0.5 rounded bg-surface-3 border border-border text-[11px] font-bold font-mono text-text-primary uppercase shadow-sm"
                    >
                      {key}
                    </kbd>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
