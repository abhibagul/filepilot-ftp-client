import { useState, useEffect } from 'react';
import { DiffEditor } from '../../lib/monacoEditor';
import { X, Loader2, GitCompare, RefreshCw } from 'lucide-react';
import * as api from '../../lib/tauri-api';
import { useConnectionStore } from '../../stores/connectionStore';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { useThemeStore } from '../../stores/themeStore';

interface DiffViewerModalProps {
  isOpen: boolean;
  onClose: () => void;
  localFilePath: string;
  remoteFilePath: string;
  fileName: string;
  /** Where the left file is read from (default: the left pane). */
  localConnectionId?: string;
}

function getEditorLanguage(fileName: string): string {
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  switch (ext) {
    case 'js':
    case 'jsx':
      return 'javascript';
    case 'ts':
    case 'tsx':
      return 'typescript';
    case 'rs':
      return 'rust';
    case 'py':
      return 'python';
    case 'html':
      return 'html';
    case 'css':
      return 'css';
    case 'json':
      return 'json';
    case 'yaml':
    case 'yml':
      return 'yaml';
    case 'toml':
      return 'toml';
    case 'xml':
      return 'xml';
    case 'md':
      return 'markdown';
    case 'sh':
    case 'bash':
      return 'shell';
    default:
      return 'plaintext';
  }
}

export function DiffViewerModal({
  isOpen,
  onClose,
  localFilePath,
  remoteFilePath,
  fileName,
  localConnectionId,
}: DiffViewerModalProps) {
  const appTheme = useThemeStore((s) => s.theme);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [localContent, setLocalContent] = useState('');
  const [remoteContent, setRemoteContent] = useState('');

  const activeConnection = useConnectionStore((s) => s.activeConnection);
  const connectionId = activeConnection?.connection_id || '';
  // The left pane may itself be attached to a server.
  const leftPaneConnectionId = useFileSystemStore((s) => s.leftConnectionId) || 'local';
  const leftConnectionId = localConnectionId ?? leftPaneConnectionId;

  const loadData = async () => {
    setLoading(true);
    setError(null);
    if (!connectionId) {
      setError('The right pane is not connected to a server.');
      setLoading(false);
      return;
    }
    try {
      const [localText, remoteText] = await Promise.all([
        api.readFileContent(leftConnectionId, localFilePath),
        api.readFileContent(connectionId, remoteFilePath),
      ]);
      setLocalContent(localText);
      setRemoteContent(remoteText);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      loadData();
    }
  }, [isOpen, localFilePath, remoteFilePath, connectionId, leftConnectionId]);

  if (!isOpen) return null;

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/75 backdrop-blur-sm animate-fade-in" onClick={onClose} />

      {/* Modal Box */}
      <div className="relative w-full h-[90vh] bg-surface-2 border border-border rounded-xl shadow-2xl flex flex-col overflow-hidden animate-scale-in">
        {/* Title bar */}
        <div className="flex items-center justify-between px-4 py-3 bg-surface-1 border-b border-border shrink-0 select-none">
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-lg bg-[#00b857]/15 text-[#00b857] shrink-0">
              <GitCompare size={16} />
            </div>
            <div className="min-w-0">
              <h3 className="text-xs font-bold text-text-primary uppercase tracking-wider">
                Compare File Changes
              </h3>
              <p className="text-[11px] text-text-secondary truncate mt-0.5 font-mono">
                {fileName}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={loadData}
              disabled={loading}
              className="p-1.5 rounded-lg border border-border-hover hover:bg-surface-hover text-text-secondary hover:text-text-primary transition-colors cursor-pointer bg-transparent"
              title="Refresh file contents"
            >
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            </button>
            <button aria-label="Close"
              onClick={onClose}
              className="p-1.5 rounded-lg border border-border-hover hover:bg-surface-hover text-text-secondary hover:text-red-400 transition-colors cursor-pointer bg-transparent"
            >
              <X size={13} />
            </button>
          </div>
        </div>

        {/* Comparison body */}
        <div className="flex-1 min-h-0 w-full overflow-hidden select-text bg-surface-0 relative">
          {loading ? (
            <div className="flex flex-col items-center justify-center h-full gap-2 text-text-muted">
              <Loader2 size={24} className="animate-spin text-brand-500" />
              <span className="text-xs">Fetching local and remote versions...</span>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center h-full p-6 text-center max-w-sm mx-auto space-y-3">
              <div className="p-3 bg-red-500/10 text-red-400 rounded-full">
                <GitCompare size={24} />
              </div>
              <div>
                <p className="text-xs text-text-primary font-bold">Compare Failed</p>
                <p className="text-[11px] text-text-muted leading-relaxed mt-1">{error}</p>
              </div>
              <button
                onClick={loadData}
                className="px-3 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-500 text-[11px] font-semibold text-white transition-all cursor-pointer border-none"
              >
                Retry Fetch
              </button>
            </div>
          ) : (
            <DiffEditor
              height="100%"
              language={getEditorLanguage(fileName)}
              theme={appTheme === 'light' ? 'light' : 'vs-dark'}
              original={localContent}
              modified={remoteContent}
              loading={
                <div className="flex items-center justify-center h-full gap-2 text-text-muted">
                  <Loader2 size={16} className="animate-spin text-brand-500" />
                  <span>Loading Monaco Diff Editor...</span>
                </div>
              }
              options={{
                readOnly: true,
                fontSize: 12,
                fontFamily: "JetBrains Mono, Fira Code, Menlo, Monaco, Consolas, monospace",
                minimap: { enabled: true },
                automaticLayout: true,
                scrollBeyondLastLine: false,
                renderSideBySide: true,
                padding: { top: 8, bottom: 8 },
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
