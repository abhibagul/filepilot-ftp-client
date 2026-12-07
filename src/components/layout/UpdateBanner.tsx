import { Download, Loader2, X, AlertTriangle } from 'lucide-react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useUpdateStore } from '../../stores/updateStore';

const RELEASES_URL = 'https://github.com/abhibagul/filepilot-ftp-client/releases/latest';

/** A slim bar shown when a new version is available or being installed. */
export function UpdateBanner() {
  const { status, version, progress, error, dismissedVersion, install, dismiss } = useUpdateStore();
  const busy = status === 'downloading' || status === 'installing';
  const show = busy || (status === 'available' && version !== dismissedVersion) || (status === 'error' && !!version);
  if (!show) return null;

  return (
    <div
      role="status"
      className="flex items-center gap-3 px-4 py-1.5 text-[12px] bg-brand-500/10 border-b border-brand-500/30 text-text-primary shrink-0"
    >
      {status === 'error' ? (
        <AlertTriangle size={14} className="text-amber-500 shrink-0" />
      ) : busy ? (
        <Loader2 size={14} className="animate-spin text-brand-500 shrink-0" />
      ) : (
        <Download size={14} className="text-brand-500 shrink-0" />
      )}
      <span className="flex-1 min-w-0 truncate">
        {status === 'downloading'
          ? `Downloading FilePilot ${version}${progress !== null ? ` (${Math.round(progress * 100)}%)` : ''}…`
          : status === 'installing'
            ? `Installing FilePilot ${version}. FilePilot will restart.`
            : status === 'error'
              ? `The update to ${version} did not install: ${error}`
              : `FilePilot ${version} is available.`}
      </span>
      {!busy && (
        <>
          <button
            onClick={() => openUrl(RELEASES_URL).catch(() => {})}
            className="text-[11.5px] font-semibold text-text-secondary hover:text-text-primary hover:underline"
          >
            What's new
          </button>
          <button
            onClick={() => void install()}
            className="px-2.5 py-1 rounded-md bg-brand-500 hover:bg-brand-600 text-white text-[11.5px] font-semibold"
          >
            {status === 'error' ? 'Try again' : 'Install and restart'}
          </button>
          <button onClick={dismiss} title="Remind me later" aria-label="Remind me later" className="p-1 rounded text-text-muted hover:text-text-primary">
            <X size={13} />
          </button>
        </>
      )}
    </div>
  );
}
