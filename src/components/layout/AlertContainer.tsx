import { useEffect } from 'react';
import { CheckCircle, AlertTriangle, AlertCircle, Info } from 'lucide-react';
import { useAlertStore } from '../../stores/alertStore';

export function AlertContainer() {
  const currentAlert = useAlertStore((s) => s.currentAlert);
  const dismissAlert = useAlertStore((s) => s.dismissAlert);

  // Close alert on Enter or Escape key press
  useEffect(() => {
    if (!currentAlert) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        dismissAlert();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentAlert, dismissAlert]);

  if (!currentAlert) return null;

  const getHeader = (type: string) => {
    switch (type) {
      case 'success':
        return {
          title: 'Operation Successful',
          color: 'text-[#00b857]',
          icon: <CheckCircle size={28} className="text-[#00b857]" />,
        };
      case 'error':
        return {
          title: 'Operation Failed',
          color: 'text-[#ef4444]',
          icon: <AlertCircle size={28} className="text-[#ef4444]" />,
        };
      case 'warning':
        return {
          title: 'Attention Required',
          color: 'text-[#facc15]',
          icon: <AlertTriangle size={28} className="text-[#facc15]" />,
        };
      default:
        return {
          title: 'Notification',
          color: 'text-[#38bdf8]',
          icon: <Info size={28} className="text-[#38bdf8]" />,
        };
    }
  };

  const header = getHeader(currentAlert.type);

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fade-in">
      <div className="flex flex-col w-full max-w-sm bg-surface-3 border border-[#d8e2e0] rounded-xl shadow-2xl overflow-hidden animate-scale-in text-xs">
        
        {/* Alert Body */}
        <div className="flex flex-col items-center text-center p-6 gap-3.5 select-text">
          <div className="p-2 bg-surface-0 rounded-full shrink-0">
            {header.icon}
          </div>
          <div className="flex flex-col gap-1.5 w-full">
            <h3 className={`text-sm font-bold ${header.color}`}>
              {header.title}
            </h3>
            <p className="text-text-secondary leading-relaxed text-[11px] max-h-48 overflow-y-auto pr-1 break-words whitespace-pre-wrap font-medium">
              {currentAlert.message}
            </p>
          </div>
        </div>

        {/* Action Button */}
        <div className="px-5 py-3.5 bg-surface-0 border-t border-border flex justify-end shrink-0">
          <button
            type="button"
            onClick={dismissAlert}
            className="w-full py-2 bg-[#00b857] hover:bg-[#009b46] text-white font-bold text-xs rounded-lg shadow-sm border-none cursor-pointer transition-all hover:scale-[1.02] active:scale-95"
          >
            OK
          </button>
        </div>
      </div>
    </div>
  );
}
