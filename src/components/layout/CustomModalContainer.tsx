import { useEffect, useState, useRef } from 'react';
import { useModalStore } from '../../stores/modalStore';
import { AlertCircle, AlertTriangle, HelpCircle, Check, X } from 'lucide-react';

export function CustomModalContainer() {
  const { confirmConfig, promptConfig, closeConfirm, closePrompt } = useModalStore();
  const [promptValue, setPromptValue] = useState('');
  // The confirm dialog's box (e.g. "Delete permanently"), unticked each time.
  const [checked, setChecked] = useState(false);
  useEffect(() => setChecked(false), [confirmConfig]);
  const confirmDanger = !!confirmConfig && (confirmConfig.danger || checked);
  const confirmLabel = confirmConfig && checked && confirmConfig.checkbox?.confirmLabel ? confirmConfig.checkbox.confirmLabel : confirmConfig?.confirmLabel;
  const promptInputRef = useRef<HTMLInputElement>(null);

  // Sync state and focus when prompt opens
  useEffect(() => {
    if (promptConfig) {
      setPromptValue(promptConfig.defaultValue || '');
      setTimeout(() => {
        promptInputRef.current?.focus();
        promptInputRef.current?.select();
      }, 50);
    }
  }, [promptConfig]);

  // Keyboard accessibility
  useEffect(() => {
    // Capture phase: Enter/Escape answer the dialog and must not also reach
    // the app underneath (e.g. open the selected file or close a panel).
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Enter') return;
      if (confirmConfig) {
        // Destructive confirmations need a deliberate click, not a stray Enter.
        if (e.key === 'Enter' && confirmDanger) return;
        // Enter on the box ticks it (the browser's own Space does too).
        if (e.key === 'Enter' && (e.target as HTMLElement | null)?.tagName === 'INPUT') return;
        e.preventDefault();
        e.stopImmediatePropagation();
        closeConfirm(e.key === 'Enter', checked);
      } else if (promptConfig) {
        e.preventDefault();
        e.stopImmediatePropagation();
        closePrompt(e.key === 'Enter' ? promptValue : null);
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [confirmConfig, confirmDanger, checked, promptConfig, promptValue, closeConfirm, closePrompt]);

  return (
    <>
      {/* Confirm Modal */}
      {confirmConfig && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          {/* Backdrop */}
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm animate-fade-in" onClick={() => closeConfirm(false)} />
          
          {/* Card */}
          <div className="relative w-full max-w-sm bg-surface-1 border border-border rounded-xl shadow-2xl p-5 text-left space-y-4 animate-scale-in">
            <div className="flex items-center gap-3">
              <div className={`p-2 rounded-lg shrink-0 ${confirmDanger ? 'bg-accent-red/10 text-accent-red' : 'bg-brand-500/10 text-brand-500'}`}>
                {confirmDanger ? <AlertTriangle size={20} /> : <HelpCircle size={20} />}
              </div>
              <h3 className="text-sm font-bold text-text-primary uppercase tracking-wider">
                {confirmConfig.title}
              </h3>
            </div>
            
            <p className="text-xs text-text-secondary leading-relaxed whitespace-pre-line break-words max-h-[50vh] overflow-y-auto">
              {confirmConfig.message}
            </p>

            {confirmConfig.checkbox && (
              <label
                className={`flex items-start gap-2.5 p-2.5 rounded-[8px] border cursor-pointer transition-colors ${
                  checked ? 'border-red-500/60 bg-red-500/10' : 'border-border bg-surface-2/60 hover:border-border-hover'
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => setChecked(e.target.checked)}
                  className="mt-0.5 accent-red-600 cursor-pointer"
                />
                <span className="flex flex-col gap-0.5">
                  <span className={`text-xs font-semibold ${checked ? 'text-red-600 dark:text-red-400' : 'text-text-primary'}`}>{confirmConfig.checkbox.label}</span>
                  {confirmConfig.checkbox.hint && <span className="text-[11px] text-text-muted leading-snug">{confirmConfig.checkbox.hint}</span>}
                </span>
              </label>
            )}
            
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
              <button
                onClick={() => closeConfirm(false)}
                className="px-3 py-1.5 rounded-lg border border-border text-[11px] font-semibold text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer transition-all flex items-center gap-1"
              >
                <X size={12} />
                Cancel
              </button>
              <button
                onClick={() => closeConfirm(true, checked)}
                className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold text-white cursor-pointer shadow-lg transition-all flex items-center gap-1 ${
                  confirmDanger
                    ? 'bg-red-600 hover:bg-red-500 shadow-red-600/15'
                    : 'bg-brand-600 hover:bg-brand-500 shadow-brand-600/15 hover:shadow-brand-500/25'
                }`}
              >
                <Check size={12} />
                {confirmLabel || 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Prompt Modal */}
      {promptConfig && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          {/* Backdrop */}
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm animate-fade-in" onClick={() => closePrompt(null)} />
          
          {/* Card */}
          <div className="relative w-full max-w-sm bg-surface-1 border border-border rounded-xl shadow-2xl p-5 text-left space-y-4 animate-scale-in">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-[#00b857]/10 text-[#00b857] shrink-0">
                <AlertCircle size={20} />
              </div>
              <h3 className="text-sm font-bold text-text-primary uppercase tracking-wider">
                {promptConfig.title}
              </h3>
            </div>
            
            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold text-text-muted uppercase tracking-wider">
                {promptConfig.message}
              </label>
              <input
                ref={promptInputRef}
                type="text"
                value={promptValue}
                onChange={(e) => setPromptValue(e.target.value)}
                placeholder={promptConfig.placeholder || 'Type here...'}
                className="w-full bg-surface-2 border border-border hover:border-brand-500/30 focus:border-brand-500 focus:outline-none rounded-lg px-3 py-2 text-xs text-text-primary transition-all"
              />
            </div>
            
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
              <button
                onClick={() => closePrompt(null)}
                className="px-3 py-1.5 rounded-lg border border-border text-[11px] font-semibold text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer transition-all flex items-center gap-1"
              >
                <X size={12} />
                Cancel
              </button>
              <button
                onClick={() => closePrompt(promptValue)}
                className="px-3 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-500 text-[11px] font-semibold text-white cursor-pointer shadow-lg shadow-brand-600/15 hover:shadow-brand-500/25 transition-all flex items-center gap-1"
              >
                <Check size={12} />
                Submit
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
