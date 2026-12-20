import { useEffect } from 'react';
import { BrandMark } from '../ui/BrandMark';
import { useTransferStore } from '../../stores/transferStore';
import { create } from 'zustand';
import { useConnectionStore } from '../../stores/connectionStore';

/**
 * The app's own title bar and window buttons (Windows and Linux: the window
 * is frameless). On macOS the native title bar stays and this draws nothing.
 */

interface FrameState {
  /** The app draws the title bar (frameless window). */
  custom: boolean;
  /** Draw a 1px outline: no system border or shadow (Windows 10, Linux). */
  outline: boolean;
  maximized: boolean;
  focused: boolean;
}

export const useWindowFrame = create<FrameState>(() => ({
  custom: false,
  outline: false,
  maximized: false,
  focused: true,
}));

const inTauri = () => typeof window !== 'undefined' && !!(window as any).__TAURI_INTERNALS__;

let started = false;
async function startWindowFrame() {
  if (started || !inTauri()) return;
  started = true;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const info = await invoke<{ custom: boolean; outline: boolean }>('window_frame');
    useWindowFrame.setState(info);
    // Full-window layers (dialogs, backdrops) start below the title bar.
    document.documentElement.toggleAttribute('data-titlebar', info.custom);
    if (!info.custom) return;

    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const win = getCurrentWindow();
    let pending = false;
    const syncMaximized = () => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        win
          .isMaximized()
          .then((maximized) => useWindowFrame.setState({ maximized }))
          .catch(() => {})
          .finally(() => (pending = false));
      });
    };
    syncMaximized();
    await win.onResized(syncMaximized);
    await win.onFocusChanged(({ payload }) => useWindowFrame.setState({ focused: payload }));
  } catch (err) {
    console.warn('Could not set up the title bar:', err);
  }
}

async function windowAction(action: 'minimize' | 'toggleMaximize' | 'close') {
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow()[action]();
  } catch (err) {
    console.error(`Window ${action} failed:`, err);
  }
}

/** Name of the server in the focused tab, for the title. */
function useConnectionTitle() {
  return useConnectionStore((s) => {
    const conn = s.activeConnection;
    if (!conn) return '';
    const profileId = s.sessions[conn.connection_id]?.profileId;
    return s.profiles.find((p) => p.id === profileId)?.name || conn.display_name || conn.host;
  });
}

export function TitleBar() {
  const { custom, maximized, focused } = useWindowFrame();
  const title = useConnectionTitle();
  // Files moving: the mark's arrow flies.
  const transferring = useTransferStore((s) => [...s.transfers.values()].some((t) => t.status === 'inprogress'));

  useEffect(() => {
    startWindowFrame();
  }, []);

  useEffect(() => {
    document.title = title ? `${title} - FilePilot` : 'FilePilot';
  }, [title]);

  if (!custom) return null;

  return (
    <header
      // The bar moves the window; a double click maximizes it (Tauri).
      data-tauri-drag-region="deep"
      className={`h-8 shrink-0 flex items-stretch select-none bg-surface-2 border-b border-border text-[12px] transition-colors ${
        focused ? 'text-text-primary' : 'text-text-muted'
      }`}
    >
      <div className="flex items-center gap-2 pl-3 pr-2 min-w-0 flex-1">
        <BrandMark size={19} busy={transferring} dimmed={!focused} />
        <span className="font-semibold shrink-0">FilePilot</span>
        {title && (
          <span className="truncate min-w-0 text-text-muted" title={title}>
            <span className="mx-1.5" aria-hidden>
              ·
            </span>
            {title}
          </span>
        )}
      </div>

      <div className="flex shrink-0" role="group" aria-label="Window">
        <WindowButton label="Minimize" onClick={() => windowAction('minimize')}>
          <path d="M0 5.5h10" />
        </WindowButton>
        <WindowButton label={maximized ? 'Restore' : 'Maximize'} onClick={() => windowAction('toggleMaximize')}>
          {maximized ? (
            <>
              <path d="M2.5 2.5v-2h7v7h-2" />
              <rect x="0.5" y="2.5" width="7" height="7" />
            </>
          ) : (
            <rect x="0.5" y="0.5" width="9" height="9" />
          )}
        </WindowButton>
        <WindowButton label="Close" close onClick={() => windowAction('close')}>
          <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" shapeRendering="geometricPrecision" />
        </WindowButton>
      </div>
    </header>
  );
}

function WindowButton({
  label,
  onClick,
  close,
  children,
}: {
  label: string;
  onClick: () => void;
  close?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      // Like native window buttons: not in the Tab order.
      tabIndex={-1}
      className={`w-[46px] h-full flex items-center justify-center cursor-default transition-colors duration-100 ${
        close
          ? 'hover:bg-[#c42b1c] hover:text-white active:bg-[#c42b1c]/80'
          : 'hover:bg-text-primary/10 active:bg-text-primary/15'
      }`}
    >
      <svg
        width="10"
        height="10"
        viewBox="0 0 10 10"
        fill="none"
        stroke="currentColor"
        strokeWidth="1"
        shapeRendering="crispEdges"
        aria-hidden
      >
        {children}
      </svg>
    </button>
  );
}

/** A 1px border around the frameless window where the system draws none. */
export function WindowOutline() {
  const { custom, outline, maximized, focused } = useWindowFrame();
  if (!custom || !outline || maximized) return null;
  return (
    <div
      aria-hidden
      className={`window-outline pointer-events-none fixed z-[10000] border ${
        focused ? 'border-border-hover' : 'border-border'
      }`}
    />
  );
}
