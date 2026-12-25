import { useEffect, useState, useRef } from 'react';
import { useModalStore } from '../../stores/modalStore';
import { AlertCircle, AlertTriangle, HelpCircle } from 'lucide-react';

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
          <div className="relative w-full max-w-md bg-surface-1 border border-border rounded-[14px] shadow-2xl p-5 text-left space-y-4 animate-scale-in">
            <div className="flex items-center gap-3">
              <div className={`w-9 h-9 rounded-[9px] shrink-0 flex items-center justify-center ${confirmDanger ? 'bg-accent-red/10 text-accent-red' : 'bg-surface-2 border border-border text-text-secondary'}`}>
                {confirmDanger ? <AlertTriangle size={17} /> : <HelpCircle size={17} />}
              </div>
              <h3 className="m-0 text-sm font-bold text-text-primary">
                {confirmConfig.title}
              </h3>
            </div>
            
            <p className="m-0 text-[12.5px] text-text-secondary leading-relaxed whitespace-pre-line break-words max-h-[50vh] overflow-y-auto">
              {confirmConfig.message}
            </p>

            {confirmConfig.checkbox && (
              <label
                className={`flex items-start gap-2.5 p-3 rounded-[9px] border cursor-pointer transition-colors ${
                  checked && !confirmConfig.checkbox.neutral ? 'border-red-500/60 bg-red-500/10' : 'border-border bg-surface-2/60 hover:border-border-hover'
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => setChecked(e.target.checked)}
                  className={`mt-0.5 cursor-pointer ${confirmConfig.checkbox.neutral ? 'accent-brand-500' : 'accent-red-600'}`}
                />
                <span className="flex flex-col gap-0.5">
                  <span className={`text-xs font-semibold ${checked && !confirmConfig.checkbox.neutral ? 'text-red-600 dark:text-red-400' : 'text-text-primary'}`}>{confirmConfig.checkbox.label}</span>
                  {confirmConfig.checkbox.hint && <span className="text-[11px] text-text-muted leading-snug">{confirmConfig.checkbox.hint}</span>}
                </span>
              </label>
            )}
            
            <div className="flex items-center justify-end gap-2 pt-1">
              {confirmConfig.source && <span className="mr-auto text-[11px] text-text-muted truncate">Asked by {confirmConfig.source}</span>}
              <button
                onClick={() => closeConfirm(false)}
                className="h-8 px-3 rounded-[7px] border border-border bg-transparent text-[12px] font-semibold text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer transition-colors"
              >
                {confirmConfig.cancelLabel || 'Cancel'}
              </button>
              <button
                onClick={() => closeConfirm(true, checked)}
                className={`h-8 px-4 rounded-[7px] border text-[12px] font-semibold cursor-pointer transition-colors ${
                  confirmDanger
                    ? 'bg-red-600 border-red-600 text-white hover:bg-red-700'
                    : 'bg-brand-500 border-brand-500 text-[#04131b] hover:brightness-110'
                }`}
              >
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
          <div className="relative w-full max-w-md bg-surface-1 border border-border rounded-[14px] shadow-2xl p-5 text-left space-y-4 animate-scale-in">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-[9px] bg-surface-2 border border-border text-text-secondary shrink-0 flex items-center justify-center">
                <AlertCircle size={17} />
              </div>
              <h3 className="m-0 text-sm font-bold text-text-primary">
                {promptConfig.title}
              </h3>
            </div>
            
            <div className="space-y-1.5">
              <label className="block text-[12px] text-text-secondary">
                {promptConfig.message}
              </label>
              <input
                ref={promptInputRef}
                type="text"
                value={promptValue}
                onChange={(e) => setPromptValue(e.target.value)}
                placeholder={promptConfig.placeholder || 'Type here...'}
                className="w-full h-9 bg-surface-1 border border-border hover:border-border-hover focus:border-brand-500 focus:outline-none rounded-[8px] px-3 text-[12.5px] text-text-primary transition-colors"
              />
            </div>
            
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                onClick={() => closePrompt(null)}
                className="h-8 px-3 rounded-[7px] border border-border bg-transparent text-[12px] font-semibold text-text-secondary hover:text-text-primary hover:bg-surface-hover cursor-pointer transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={() => closePrompt(promptValue)}
                className="h-8 px-4 rounded-[7px] border border-brand-500 bg-brand-500 text-[12px] font-semibold text-[#04131b] cursor-pointer hover:brightness-110"
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
