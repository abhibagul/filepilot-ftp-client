import { X, CheckCircle, AlertTriangle, AlertCircle, Info } from 'lucide-react';
import { useToastStore } from '../../stores/toastStore';

export function ToastContainer() {
  const toasts = useToastStore((s) => s.toasts);
  const removeToast = useToastStore((s) => s.removeToast);

  const getIcon = (type: string) => {
    switch (type) {
      case 'success':
        return <CheckCircle size={15} className="text-[#00b857] shrink-0" />;
      case 'error':
        return <AlertCircle size={15} className="text-[#ef4444] shrink-0" />;
      case 'warning':
        return <AlertTriangle size={15} className="text-[#facc15] shrink-0" />;
      default:
        return <Info size={15} className="text-[#38bdf8] shrink-0" />;
    }
  };

  const getBorderColor = (type: string) => {
    switch (type) {
      case 'success':
        return 'border-l-4 border-l-[#00b857] border-y border-r border-border';
      case 'error':
        return 'border-l-4 border-l-[#ef4444] border-y border-r border-border';
      case 'warning':
        return 'border-l-4 border-l-[#facc15] border-y border-r border-border';
      default:
        return 'border-l-4 border-l-[#38bdf8] border-y border-r border-border';
    }
  };

  return (
    <div role="status" aria-live="polite" className="fixed bottom-4 right-4 z-[9999] flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] pointer-events-none">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`flex items-start gap-3 p-3.5 bg-surface-2 rounded shadow-2xl text-left pointer-events-auto animate-slide-in-right ${getBorderColor(
            toast.type
          )}`}
        >
          {getIcon(toast.type)}
          <div className="flex-1 min-w-0 break-words select-text text-[11px] font-semibold text-text-primary leading-snug font-sans">
            {toast.message}
          </div>
          <button aria-label="Dismiss notification"
            onClick={() => removeToast(toast.id)}
            className="p-0.5 rounded hover:bg-surface-hover text-text-muted hover:text-text-primary transition-colors border-none bg-transparent cursor-pointer shrink-0"
          >
            <X size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}
