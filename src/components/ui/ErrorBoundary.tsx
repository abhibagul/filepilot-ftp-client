import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';

interface Props {
  children: ReactNode;
  /** What failed, in words: "This tab", "FilePilot". */
  what: string;
  /** Changing this (e.g. the tab in front) clears the failure and tries again. */
  resetKey?: unknown;
  /** The whole window: offer a reload rather than a retry. */
  full?: boolean;
}

interface State {
  error: Error | null;
}

/**
 * A part of the window that fails to draw shows what happened and a way on,
 * instead of leaving the whole window blank.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Also in the log file ("Copy diagnostics"), see errorLogging.
    console.error(`${this.props.what} failed to draw:`, error, info.componentStack);
    // The whole app failed before it took over from the splash screen: show
    // the window anyway, so this message is seen.
    if (this.props.full) {
      void import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke('close_splashscreen'))
        .catch(() => {});
    }
  }

  componentDidUpdate(prev: Props): void {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const copy = () => void navigator.clipboard?.writeText(`${error.name}: ${error.message}\n${error.stack ?? ''}`).catch(() => {});
    return (
      <div role="alert" className={`flex items-center justify-center p-6 ${this.props.full ? 'h-screen bg-surface-0' : 'flex-1 h-full'}`}>
        <div className="flex flex-col items-center gap-2 text-center max-w-sm">
          <div className="p-3 rounded-full bg-accent-red/10 text-accent-red">
            <AlertTriangle size={20} />
          </div>
          <p className="text-sm font-semibold text-text-primary">{this.props.what} could not be shown</p>
          <p className="text-[11px] text-text-muted break-words">{error.message || String(error)}</p>
          <div className="flex items-center gap-2 mt-2">
            <button
              type="button"
              onClick={() => (this.props.full ? window.location.reload() : this.setState({ error: null }))}
              className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-brand-600 hover:bg-brand-500 text-white cursor-pointer border-none"
            >
              {this.props.full ? 'Reload' : 'Try again'}
            </button>
            <button
              type="button"
              onClick={copy}
              className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-surface-2 border border-border text-text-primary hover:bg-surface-3 cursor-pointer"
            >
              Copy details
            </button>
          </div>
        </div>
      </div>
    );
  }
}
