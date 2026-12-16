import { useState, useEffect, useRef } from 'react';
import Editor from '../../lib/monacoEditor';
import { useThemeStore } from '../../stores/themeStore';
import { Play, Save, FileCode, Terminal, HelpCircle, Columns, Rows, Square } from 'lucide-react';
import { useMacroStore, MacroScript } from '../../stores/macroStore';
import { runMacroInSandbox, stopAllScripts } from '../../lib/macroSandbox';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { SplitPane } from './SplitPane';
import { useToastStore } from '../../stores/toastStore';

interface MacroEditorTabPaneProps {
  tab: {
    id: string;
    macroScriptId?: string;
  };
}

export function MacroEditorTabPane({ tab }: MacroEditorTabPaneProps) {
  const appTheme = useThemeStore((s) => s.theme);
  const {
    scripts,
    logs,
    isRunning,
    loadScripts,
    saveScript,
    setRunning,
    addLog,
    clearLogs,
  } = useMacroStore();

  const { addMacroDocsTab } = useFileSystemStore();

  const [scriptName, setScriptName] = useState<string>('My Custom Macro');
  const [code, setCode] = useState<string>('// Type your custom automation script here\nfp.log("Hello, FilePilot!");');
  const [direction, setDirection] = useState<'horizontal' | 'vertical'>('horizontal');
  const consoleBottomRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<any>(null);
  const completionsRef = useRef<any>(null);

  // Clean up completions on unmount
  useEffect(() => {
    return () => {
      if (completionsRef.current) {
        completionsRef.current.dispose();
      }
    };
  }, []);

  const handleEditorDidMount = (editor: any, monaco: any) => {
    editorRef.current = editor;

    if (completionsRef.current) {
      completionsRef.current.dispose();
    }

    completionsRef.current = monaco.languages.registerCompletionItemProvider('javascript', {
      triggerCharacters: ['.'],
      provideCompletionItems: (model: any, position: any) => {
        // Get text up to the position to see if we typed "fp."
        const textUntilPosition = model.getValueInRange({
          startLineNumber: position.lineNumber,
          startColumn: 1,
          endLineNumber: position.lineNumber,
          endColumn: position.column
        });

        // Check if it ends with "fp."
        const isFpDot = textUntilPosition.endsWith('fp.');

        const suggestions = [
          {
            label: 'list',
            kind: monaco.languages.CompletionItemKind.Method,
            insertText: 'list(${1:connectionId}, "${2:path}")',
            insertTextRules: monaco.languages.CompletionItemInsertRule.InsertAsSnippet,
            documentation: 'Lists all files and directories at the specified path.\nReturns an array of file entry objects.',
            detail: 'fp.list(connId, path)'
          },
          {
            label: 'copy',
            kind: monaco.languages.CompletionItemKind.Method,
            insertText: 'copy(${1:srcConnId}, "${2:srcPath}", ${3:destConnId}, "${4:destPath}")',
            insertTextRules: monaco.languages.CompletionItemInsertRule.InsertAsSnippet,
            documentation: "Copies a file or folder recursively using FilePilot's multi-cloud pipeline engine.",
            detail: 'fp.copy(srcC, srcP, destC, destP)'
          },
          {
            label: 'move',
            kind: monaco.languages.CompletionItemKind.Method,
            insertText: 'move(${1:srcConnId}, "${2:srcPath}", ${3:destConnId}, "${4:destPath}")',
            insertTextRules: monaco.languages.CompletionItemInsertRule.InsertAsSnippet,
            documentation: 'Moves a file or folder recursively (copies then deletes source).',
            detail: 'fp.move(srcC, srcP, destC, destP)'
          },
          {
            label: 'rename',
            kind: monaco.languages.CompletionItemKind.Method,
            insertText: 'rename(${1:connId}, "${2:oldPath}", "${3:newName}")',
            insertTextRules: monaco.languages.CompletionItemInsertRule.InsertAsSnippet,
            documentation: 'Renames a file or folder.',
            detail: 'fp.rename(connId, oldPath, newName)'
          },
          {
            label: 'delete',
            kind: monaco.languages.CompletionItemKind.Method,
            insertText: 'delete(${1:connId}, "${2:path}")',
            insertTextRules: monaco.languages.CompletionItemInsertRule.InsertAsSnippet,
            documentation: 'Deletes a file or directory recursively.',
            detail: 'fp.delete(connId, path)'
          },
          {
            label: 'notify',
            kind: monaco.languages.CompletionItemKind.Method,
            insertText: 'notify("${1:webhookUrl}", "${2:message}")',
            insertTextRules: monaco.languages.CompletionItemInsertRule.InsertAsSnippet,
            documentation: 'Fires a POST request payload to a Discord or Slack Webhook to alert system channels.',
            detail: 'fp.notify(webhookUrl, message)'
          },
          {
            label: 'log',
            kind: monaco.languages.CompletionItemKind.Method,
            insertText: 'log("${1:message}")',
            insertTextRules: monaco.languages.CompletionItemInsertRule.InsertAsSnippet,
            documentation: 'Appends a log line to the live terminal stdout stream.',
            detail: 'fp.log(message)'
          },
          {
            label: 'sleep',
            kind: monaco.languages.CompletionItemKind.Method,
            insertText: 'sleep(${1:milliseconds})',
            insertTextRules: monaco.languages.CompletionItemInsertRule.InsertAsSnippet,
            documentation: 'Pause script execution flow for the given duration.',
            detail: 'fp.sleep(ms)'
          }
        ];

        // If they typed "fp.", return just the methods (e.g. "list", "copy") to insert after the dot
        if (isFpDot) {
          return { suggestions };
        }

        // If they didn't type "fp." yet, suggest the full "fp.list", "fp.copy" etc.
        const fullSuggestions = suggestions.map(s => ({
          ...s,
          label: `fp.${s.label}`,
          insertText: `await fp.${s.insertText}`
        }));

        // Also suggest "fp" as a standalone object
        fullSuggestions.unshift({
          label: 'fp',
          kind: monaco.languages.CompletionItemKind.Variable,
          insertText: 'fp',
          documentation: 'FilePilot Automation Global Helper Object',
          detail: 'FilePilot Helper'
        } as any);

        return { suggestions: fullSuggestions };
      }
    });
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const text = e.dataTransfer.getData('text/plain') || '';
    if (!text) return;

    let insertText = text;
    try {
      const data = JSON.parse(text);
      if (data && data.entry) {
        // A JS string literal: escapes backslashes and quotes in the path.
        const path = JSON.stringify(String(data.entry.path));
        const isDir = data.entry.entry_type === 'directory';
        
        // null is the local disk; the left pane may show a server too.
        const fs = useFileSystemStore.getState();
        const currentTab = fs.tabs.find(t => t.id === fs.activeTabId);
        const rawId = data.pane === 'remote' ? currentTab?.connectionId : fs.leftConnectionId;
        const connId = rawId ? `'${rawId}'` : 'null';
        
        if (isDir) {
          insertText = `await fp.list(${connId}, ${path})`;
        } else {
          insertText = path;
        }
      }
    } catch (_) {
      // Normal plain text fallback
    }

    if (editorRef.current) {
      const editor = editorRef.current;
      const position = editor.getPosition();
      if (position) {
        editor.executeEdits('drag-drop', [{
          range: {
            startLineNumber: position.lineNumber,
            startColumn: position.column,
            endLineNumber: position.lineNumber,
            endColumn: position.column
          },
          text: insertText,
          forceMoveMarkers: true
        }]);
        editor.focus();
      }
    }
  };

  // Load scripts on mount
  useEffect(() => {
    loadScripts();
  }, []);

  // Load the tab's script once (and again only if the tab points at another
  // script): reloading on every store change would throw away unsaved edits
  // whenever any macro is saved.
  const loadedScriptId = useRef<string | null>(null);
  useEffect(() => {
    if (!tab.macroScriptId || loadedScriptId.current === tab.macroScriptId) return;
    const active = scripts.find(s => s.id === tab.macroScriptId);
    if (active) {
      loadedScriptId.current = tab.macroScriptId;
      setScriptName(active.name);
      setCode(active.code);
    }
  }, [tab.macroScriptId, scripts]);

  // Auto-scroll console logs
  useEffect(() => {
    consoleBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  const handleRun = async () => {
    if (isRunning) return;
    setRunning(true);
    addLog('--- Starting execution ---');
    try {
      await runMacroInSandbox(code);
      addLog('--- Execution finished successfully ---');
    } catch (err: any) {
      addLog(`❌ Execution crashed: ${err.message || err}`);
    } finally {
      setRunning(false);
    }
  };

  useEffect(() => {
    const handleRunTrigger = (e: any) => {
      if (tab.macroScriptId === e.detail.scriptId) {
        handleRun();
      }
    };
    window.addEventListener('run-macro', handleRunTrigger);
    return () => {
      window.removeEventListener('run-macro', handleRunTrigger);
    };
  }, [tab.macroScriptId, code, isRunning]);

  const handleSave = () => {
    if (!tab.macroScriptId) return;
    const updatedScript: MacroScript = {
      id: tab.macroScriptId,
      name: scriptName,
      code,
    };
    saveScript(updatedScript);
    // Show the new name on the tab.
    useFileSystemStore.setState((s) => ({
      tabs: s.tabs.map((t) => (t.id === tab.id ? { ...t, title: `Macro: ${scriptName}` } : t)),
    }));
    useToastStore.getState().addToast('Script saved.', 'success', 2500);
  };

  return (
    <div className="flex-1 min-h-0 bg-surface-1 animate-scale-in text-left">
      <SplitPane direction={direction} initialSize={direction === 'horizontal' ? 70 : 450} minSize={150}>
        
        {/* Left panel: Code Editor */}
        <div className="flex flex-col w-full h-full min-w-0">
          {/* Toolbar */}
          <div className="px-4 py-2 border-b border-border bg-surface-0/30 flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2 flex-1 min-w-[200px]">
              <span className="text-[11px] font-black text-text-primary uppercase tracking-wider flex items-center gap-1.5">
                <FileCode className="w-4 h-4 text-[#00b857] animate-pulse" />
                <span>Editing Macro Script</span>
              </span>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={scriptName}
                onChange={(e) => setScriptName(e.target.value)}
                className="bg-surface-0 text-text-primary text-[11px] rounded-lg px-2.5 py-1.5 border border-border focus:outline-none focus:border-[#00b857] min-w-[180px]"
                placeholder="Macro Name"
              />
              <button
                onClick={handleSave}
                className="p-1.5 rounded-lg bg-surface-1 hover:bg-surface-hover text-text-primary border border-border hover:border-brand-500/40 font-bold text-[11px] cursor-pointer flex items-center gap-1"
              >
                <Save size={11} className="text-brand-400" />
                <span>Save Macro</span>
              </button>
              
              <button
                onClick={addMacroDocsTab}
                className="p-1.5 rounded-lg bg-surface-1 hover:bg-surface-hover text-text-primary border border-border hover:border-[#00b857]/40 font-bold text-[11px] cursor-pointer flex items-center gap-1"
                title="Open API Documentation Tab"
              >
                <HelpCircle size={11} className="text-[#00b857]" />
                <span>View Docs</span>
              </button>

              {/* Layout Switcher Buttons */}
              <div className="flex items-center bg-surface-0 border border-border rounded-lg p-0.5 ml-1">
                <button
                  onClick={() => setDirection('horizontal')}
                  className={`p-1 rounded transition-all cursor-pointer border-none bg-transparent flex items-center ${
                    direction === 'horizontal' ? 'text-[#00b857] bg-surface-1' : 'text-slate-400 hover:text-text-primary'
                  }`}
                  title="Split Horizontally (Side-by-Side)"
                >
                  <Columns size={11} />
                </button>
                <button
                  onClick={() => setDirection('vertical')}
                  className={`p-1 rounded transition-all cursor-pointer border-none bg-transparent flex items-center ${
                    direction === 'vertical' ? 'text-[#00b857] bg-surface-1' : 'text-slate-400 hover:text-text-primary'
                  }`}
                  title="Split Vertically (Stacked)"
                >
                  <Rows size={11} />
                </button>
              </div>
            </div>
          </div>

          {/* Monaco code block */}
          <div className="flex-1 min-h-0 bg-surface-1" onDragOver={handleDragOver} onDrop={handleDrop}>
            <Editor
              height="100%"
              defaultLanguage="javascript"
              value={code}
              theme={appTheme === 'light' ? 'light' : 'vs-dark'}
              onChange={(val) => setCode(val || '')}
              onMount={handleEditorDidMount}
              options={{
                minimap: { enabled: false },
                fontSize: 11.5,
                fontFamily: 'Fira Code, Menlo, Monaco, Consolas, Courier New, monospace',
                lineNumbersMinChars: 3,
                automaticLayout: true,
                scrollbar: {
                  vertical: 'visible',
                  horizontal: 'visible',
                },
              }}
            />
          </div>

          {/* Run bar */}
          <div className="p-3 border-t border-border bg-surface-0/40 flex items-center justify-between shrink-0">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <HelpCircle size={12} className="text-cyan-405" />
              <span>Uses global variable <code>fp</code> (e.g. <code>await fp.list(null, '/')</code>).</span>
            </div>
            {isRunning ? (
              <button
                onClick={() => {
                  stopAllScripts();
                  addLog('--- Stopped ---');
                }}
                className="px-4 py-1.5 rounded-lg font-bold border-none cursor-pointer flex items-center gap-1.5 text-xs bg-accent-red text-white hover:opacity-90"
              >
                <Square size={12} />
                <span>Stop</span>
              </button>
            ) : (
              <button
                onClick={handleRun}
                className="px-4 py-1.5 rounded-lg font-bold border-none cursor-pointer flex items-center gap-1.5 transition-all text-xs bg-[#00b857] text-white hover:bg-[#00a34b]"
              >
                <Play size={12} />
                <span>Run Script</span>
              </button>
            )}
          </div>
        </div>

        {/* Right panel: Terminal Logs Console */}
        <div className="flex flex-col w-full h-full min-w-0 bg-surface-0">
          {/* Header */}
          <div className="px-4 py-2.5 border-b border-border bg-surface-1 flex items-center justify-between shrink-0">
            <div className="flex items-center gap-1.5">
              <Terminal size={13} className="text-[#00b857]" />
              <span className="text-[11px] font-black text-text-primary uppercase tracking-wider">Console Log Output</span>
            </div>
            <button
              onClick={clearLogs}
              className="text-[11px] font-bold text-slate-400 hover:text-white bg-transparent border-none cursor-pointer"
            >
              Clear
            </button>
          </div>

          {/* Logs List */}
          <div className="flex-1 overflow-y-auto p-3 font-mono text-[11px] space-y-1 scrollbar-thin scrollbar-thumb-[#113243]">
            {logs.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-slate-400 gap-1.5">
                <Terminal size={18} className="opacity-25" />
                <span className="text-[11px] italic">Console feed is empty</span>
              </div>
            ) : (
              logs.map((log, i) => (
                <div 
                  key={i} 
                  className={`leading-relaxed whitespace-pre-wrap ${
                    log.includes('❌') 
                      ? 'text-red-400' 
                      : log.includes('⚠️') 
                        ? 'text-yellow-400' 
                        : log.includes('✅') 
                          ? 'text-green-400'
                          : log.includes('[SCRIPT]')
                            ? 'text-text-primary'
                            : 'text-slate-455'
                  }`}
                >
                  {log}
                </div>
              ))
            )}
            <div ref={consoleBottomRef} />
          </div>
        </div>

      </SplitPane>
    </div>
  );
}
