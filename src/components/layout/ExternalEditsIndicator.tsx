import { useState } from 'react';
import { FilePen, X, Loader2, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useExternalEditStore } from '../../stores/externalEditStore';

/** "2 files in your editor" in the status bar, with a list to stop them. */
export function ExternalEditsIndicator() {
  const edits = useExternalEditStore((s) => s.edits);
  const stop = useExternalEditStore((s) => s.stop);
  const [open, setOpen] = useState(false);
  const list = Object.values(edits);
  if (list.length === 0) return null;
  const failing = list.some((e) => e.status === 'error');

  return (
    <span className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={`flex items-center gap-1 px-1.5 rounded hover:bg-surface-hover border-none bg-transparent cursor-pointer text-[11px] ${failing ? 'text-accent-red' : 'text-text-secondary'}`}
        title="Files open in your editor; saves are uploaded"
      >
        {failing ? <AlertTriangle size={11} /> : <FilePen size={11} />}
        {list.length} in your editor
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute bottom-full right-0 mb-1 z-50 w-80 bg-surface-1 border border-border rounded-lg shadow-xl p-1 text-xs text-left">
            <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-text-muted">Uploaded on every save</div>
            {list.map((e) => (
              <div key={e.id} className="flex items-start gap-2 px-2 py-1.5 rounded hover:bg-surface-hover">
                <span className="mt-0.5 shrink-0">
                  {e.status === 'uploading' ? (
                    <Loader2 size={12} className="animate-spin text-text-muted" />
                  ) : e.status === 'error' ? (
                    <AlertTriangle size={12} className="text-accent-red" />
                  ) : (
                    <CheckCircle2 size={12} className={e.lastUpload ? 'text-accent-green' : 'text-text-muted'} />
                  )}
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block truncate font-medium text-text-primary">{e.name}</span>
                  <span className="block truncate text-[11px] text-text-muted">
                    {e.status === 'error'
                      ? e.message
                      : e.lastUpload
                        ? `Uploaded ${new Date(e.lastUpload).toLocaleTimeString()}`
                        : e.remote_path}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => stop(e.id)}
                  title="Stop uploading saves"
                  aria-label={`Stop watching ${e.name}`}
                  className="p-0.5 rounded text-text-muted hover:text-accent-red border-none bg-transparent cursor-pointer"
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </span>
  );
}
