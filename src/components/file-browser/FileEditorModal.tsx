import { useState, useEffect, useRef } from 'react';
import { X, Loader2, Save, AlertCircle, Code } from 'lucide-react';
import Editor from '../../lib/monacoEditor';
import * as api from '../../lib/tauri-api';
import { useConnectionStore } from '../../stores/connectionStore';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { useThemeStore } from '../../stores/themeStore';
import { canSudo, isPermissionError, sudoSave } from '../../lib/sudoUpload';
import { useModalStore } from '../../stores/modalStore';
import { useToastStore } from '../../stores/toastStore';
import { markUnsaved } from '../../lib/quitGuard';

interface FileEditorModalProps {
  isOpen: boolean;
  onClose: () => void;
  connectionId: string;
  filePath: string;
  fileName: string;
  initialLine?: number;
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

export function FileEditorModal({
  isOpen,
  onClose,
  connectionId,
  filePath,
  fileName,
  initialLine,
}: FileEditorModalProps) {
  const appTheme = useThemeStore((s) => s.theme);
  const [content, setContent] = useState('');
  const [editorRef, setEditorRef] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  /** The text as read (or last saved): to see unsaved edits and changes made elsewhere meanwhile. */
  const loadedRef = useRef<string | null>(null);
  /** A save is under way: a second click or Ctrl+S waits for it. */
  const savingRef = useRef(false);
  /** Bumped by each save: what counts as unsaved is looked at again. */
  const [savedAt, setSavedAt] = useState(0);
  const monacoRef = useRef<any>(null);
  const [decorations, setDecorations] = useState<string[]>([]);
  const [collaborators, setCollaborators] = useState<Record<string, { line: number; col: number }>>({});

  const lastConnectRequest = useConnectionStore((s) => s.lastConnectRequest);
  const localUserName = lastConnectRequest?.username || 'FilePilot user';

  // Live cursor sharing goes through the corporate vault server of the
  // active profile (the same server that stores file versions on save).
  // Profiles that are not in a vault have no collaboration server.
  useEffect(() => {
    if (!isOpen || loading) return;

    let socket: WebSocket | null = null;
    let cancelled = false;

    (async () => {
      const { sessions, profiles } = useConnectionStore.getState();
      // The profile of the connection this file lives on (local files: none).
      const activeProfileId = sessions[connectionId]?.profileId ?? null;
      const profile = profiles.find((p) => p.id === activeProfileId);
      const vaultId = profile?.tags?.find((t: string) => t.startsWith('vault:'))?.substring(6);
      if (!vaultId) return;
      let vault: { url?: string; token?: string } | undefined;
      try {
        const raw = await api.getSetting('corporate_vaults');
        vault = raw ? (JSON.parse(raw) as { id: string; url?: string; token?: string }[]).find((v) => v.id === vaultId) : undefined;
      } catch {
        return;
      }
      if (!vault?.url || cancelled) return;
      let wsUrl: URL;
      try {
        wsUrl = new URL('/collaboration', new URL(vault.url).origin);
      } catch {
        return;
      }
      wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
      wsUrl.search = new URLSearchParams({
        file: filePath,
        connection: activeProfileId ?? '',
        user: localUserName,
        token: vault.token ?? '',
      }).toString();

      socket = new WebSocket(wsUrl.toString());
      wsRef.current = socket;
      socket.onerror = () => {
        // The vault may not offer collaboration; editing works without it.
      };
      socket.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data);
          if (payload.type === 'cursor') {
            setCollaborators((prev) => ({
              ...prev,
              [payload.user]: { line: payload.line, col: payload.col },
            }));
          } else if (payload.type === 'leave') {
            setCollaborators((prev) => {
              const next = { ...prev };
              delete next[payload.user];
              return next;
            });
          }
        } catch (err) {
          console.error('[WS Collab Client] Error processing message:', err);
        }
      };
    })();

    return () => {
      cancelled = true;
      socket?.close();
      wsRef.current = null;
      setCollaborators({});
      setDecorations([]);
    };
  }, [isOpen, filePath, loading, connectionId]);

  // Push local cursor state changes
  useEffect(() => {
    if (!editorRef) return;

    const disposable = editorRef.onDidChangeCursorPosition((e: any) => {
      const socket = wsRef.current;
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({
          type: 'cursor',
          line: e.position.lineNumber,
          col: e.position.column,
        }));
      }
    });

    return () => {
      disposable.dispose();
    };
  }, [editorRef]);

  // Update editor overlays for remote cursors
  useEffect(() => {
    if (!editorRef || !monacoRef.current) return;

    const monaco = monacoRef.current;
    
    const newDecorations = Object.entries(collaborators).map(([user, pos]) => {
      return {
        range: new monaco.Range(pos.line, pos.col, pos.line, pos.col),
        options: {
          className: 'border-l-2 border-brand-500 h-4 animate-pulse',
          hoverMessage: { value: `**${user}** is here` },
          before: {
            content: ` ${user} `,
            inlineClassName: 'text-[11px] bg-brand-500/20 text-brand-400 font-bold border border-brand-500/30 rounded px-1 py-0.5 ml-1 select-none pointer-events-none'
          }
        }
      };
    });

    const nextDecorations = editorRef.deltaDecorations(decorations, newDecorations);
    setDecorations(nextDecorations);
  }, [collaborators, editorRef]);

  useEffect(() => {
    if (!isOpen) return;

    setLoading(true);
    setError(null);
    loadedRef.current = null;

    api.readFileContent(connectionId, filePath)
      .then((val) => {
        loadedRef.current = val;
        setContent(val);
        setLoading(false);
      })
      .catch((err) => {
        setError(String(err));
        setLoading(false);
      });
  }, [isOpen, connectionId, filePath]);

  useEffect(() => {
    if (editorRef && initialLine && !loading) {
      setTimeout(() => {
        editorRef.revealLineInCenter(initialLine);
        editorRef.setPosition({ lineNumber: initialLine, column: 1 });
        editorRef.focus();
      }, 100);
    }
  }, [editorRef, initialLine, loading]);

  /** Close, asking first when there are edits that were not saved. */
  const requestClose = async () => {
    if (loadedRef.current !== null && content !== loadedRef.current) {
      const ok = await useModalStore
        .getState()
        .confirm('Discard your changes?', `Your changes to “${fileName}” have not been saved.`, { danger: true, confirmLabel: 'Discard changes' });
      if (!ok) return;
    }
    onClose();
  };

  /** Save, then close (the button) or keep editing (Ctrl+S). */
  const handleSave = async (close = true) => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      // Changed elsewhere since it was opened (someone else, a deploy…)?
      // Saving would silently undo that: ask.
      const opened = loadedRef.current;
      if (opened !== null) {
        const now = await api.readFileContent(connectionId, filePath).catch(() => null);
        if (now !== null && now !== opened && now !== content) {
          const ok = await useModalStore
            .getState()
            .confirm('Changed since you opened it', `“${fileName}” was changed by someone or something else after you opened it. Save over those changes?`, {
              danger: true,
              confirmLabel: 'Save over them',
            });
          if (!ok) {
            setSaving(false);
            savingRef.current = false;
            return;
          }
        }
      }
      try {
        await api.writeFileContent(connectionId, filePath, content);
      } catch (err) {
        // Refused for permission on an SSH server: offer to save as superuser (Settings → Safety).
        if (!canSudo(connectionId) || !isPermissionError(err) || !(await sudoSave(connectionId, filePath, content))) throw err;
      }

      try {
        // Only files on a vault-managed connection are versioned in that
        // vault; never local files or files from another server.
        const activeProfileId = useConnectionStore.getState().sessions[connectionId]?.profileId ?? null;
        if (activeProfileId) {
          const profiles = useConnectionStore.getState().profiles;
          const profile = profiles.find(p => p.id === activeProfileId);
          if (profile && profile.tags) {
            const vaultTag = profile.tags.find((t: string) => t.startsWith('vault:'));
            if (vaultTag) {
              const vaultId = vaultTag.substring(6);
              const vts = await api.getSetting('corporate_vaults');
              if (vts) {
                const vaults = JSON.parse(vts);
                const vault = vaults.find((v: any) => v.id === vaultId);
                if (vault) {
                  try {
                    const origin = new URL(vault.url).origin;
                    await fetch(`${origin}/v1/files/version`, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        token: vault.token,
                        connectionId: activeProfileId,
                        profileName: profile.name,
                        filePath,
                        content
                      })
                    }).catch(err => console.error('[Vault Version Save Error]', err));
                  } catch (urlErr) {
                    console.error('[Vault URL Parse Error]', urlErr);
                  }
                }
              }
            }
          }
        }
      } catch (backupErr) {
        console.error('Failed to dispatch version backup to vault:', backupErr);
      }

      loadedRef.current = content;
      savingRef.current = false;
      setSavedAt(Date.now());
      // Show the new size / date in whichever pane lists this file.
      useFileSystemStore.getState().refreshPlace(connectionId).catch(() => {});

      setSaving(false);
      if (close) onClose();
      else useToastStore.getState().addToast(`Saved ${fileName}`, 'success', 2000);
    } catch (err) {
      setError(String(err));
      setSaving(false);
    } finally {
      savingRef.current = false;
    }
  };
  const saveRef = useRef(handleSave);
  // Quitting the app with unsaved changes here asks first.
  useEffect(() => {
    const id = `editor:${connectionId}:${filePath}`;
    markUnsaved(id, isOpen && loadedRef.current !== null && content !== loadedRef.current);
    return () => markUnsaved(id, false);
  }, [isOpen, content, connectionId, filePath, savedAt]);
  saveRef.current = handleSave;

  if (!isOpen) return null;

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="flex flex-col w-full h-[90vh] max-w-5xl bg-surface-1 border border-border rounded-xl overflow-hidden shadow-2xl animate-fade-in">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-4 py-3 bg-surface-2 border-b border-border shrink-0">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-text-primary flex items-center gap-2">
              <Code size={14} className="text-brand-400" />
              <span className="truncate">{fileName}</span>
            </h3>
            <p className="text-[11px] text-text-muted truncate mt-0.5 font-mono">{filePath}</p>
          </div>
          <button aria-label="Close"
            onClick={() => void requestClose()}
            className="p-1 rounded-md hover:bg-surface-3 text-text-muted hover:text-text-primary transition-colors border-none bg-transparent cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 min-h-0 relative bg-surface-0 flex">
          {loading ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3">
              <Loader2 size={28} className="text-brand-500 animate-spin" />
              <span className="text-xs text-text-muted">Loading file content...</span>
            </div>
          ) : error && loadedRef.current === null ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
              <div className="p-3 bg-accent-red/10 rounded-full text-accent-red mb-3">
                <AlertCircle size={28} />
              </div>
              <p className="text-sm font-semibold text-text-primary mb-1">Failed to read file</p>
              <p className="text-xs text-text-muted max-w-md">{error}</p>
              <button
                onClick={onClose}
                className="mt-4 px-3 py-1.5 bg-surface-2 border border-border hover:bg-surface-3 rounded-lg text-xs font-semibold text-text-primary transition-all border-none cursor-pointer"
              >
                Close Editor
              </button>
            </div>
          ) : (
            <div className="flex-1 min-h-0 w-full overflow-hidden select-text">
              <Editor
                onMount={(editor, monaco) => {
                  setEditorRef(editor);
                  monacoRef.current = monaco;
                  // Ctrl+S (Cmd+S) saves and keeps the file open.
                  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void saveRef.current(false));
                }}
                height="100%"
                language={getEditorLanguage(fileName)}
                theme={appTheme === 'light' ? 'light' : 'vs-dark'}
                value={content}
                onChange={(val) => setContent(val || '')}
                loading={
                  <div className="flex items-center justify-center h-full gap-2 text-text-muted">
                    <Loader2 size={16} className="animate-spin text-brand-500" />
                    <span>Loading Monaco Editor...</span>
                  </div>
                }
                options={{
                  fontSize: 12,
                  fontFamily: "JetBrains Mono, Fira Code, Menlo, Monaco, Consolas, monospace",
                  minimap: { enabled: true },
                  automaticLayout: true,
                  scrollBeyondLastLine: false,
                  padding: { top: 8, bottom: 8 },
                  tabSize: 2,
                  lineNumbersMinChars: 3,
                }}
              />
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="flex items-center justify-between px-4 py-3 bg-surface-2 border-t border-border shrink-0">
          <div className="flex-1 pr-4">
            {error && (
              <p className="text-[11px] text-accent-red font-medium flex items-center gap-1.5">
                <AlertCircle size={12} className="shrink-0" />
                <span className="truncate">{error}</span>
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => void requestClose()}
              disabled={saving}
              className="px-3.5 py-1.5 bg-surface-3 hover:bg-surface-hover border border-border text-xs font-semibold text-text-primary rounded-lg transition-all cursor-pointer border-none disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              onClick={() => void handleSave()}
              disabled={loading || saving}
              className="flex items-center gap-1.5 px-4 py-1.5 bg-brand-600 hover:bg-brand-500 disabled:bg-brand-600/50 text-white font-semibold text-xs rounded-lg shadow-lg hover:shadow-brand-500/20 active:scale-95 transition-all cursor-pointer border-none disabled:opacity-50"
            >
              {saving ? (
                <>
                  <Loader2 size={13} className="animate-spin" />
                  <span>Saving...</span>
                </>
              ) : (
                <>
                  <Save size={13} />
                  <span>Save</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
