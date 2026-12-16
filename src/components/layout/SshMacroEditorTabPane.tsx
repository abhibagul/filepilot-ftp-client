import { useState, useEffect, useRef } from 'react';
import Editor from '../../lib/monacoEditor';
import { useThemeStore } from '../../stores/themeStore';
import { Play, Save, FileCode, Terminal, HelpCircle, Columns, Rows } from 'lucide-react';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { SplitPane } from './SplitPane';
import { invoke } from '@tauri-apps/api/core';
import { saveDurable } from '../../lib/durableStorage';
import { Select } from '../ui/Select';

interface SshMacroEditorTabPaneProps {
  tab: {
    id: string;
    sshMacroId?: string;
  };
}

interface MacroSnippet {
  id: string;
  label: string;
  command: string;
  category: string;
}

export function SshMacroEditorTabPane({ tab }: SshMacroEditorTabPaneProps) {
  const appTheme = useThemeStore((s) => s.theme);
  const [macroId, setMacroId] = useState<string>(tab.sshMacroId || '');
  const [scriptName, setScriptName] = useState<string>('My Custom SSH Macro');
  const [code, setCode] = useState<string>(
    `# FilePilot SSH Command Macro Script\n# Lines starting with '#' are comments and ignored during run.\n# Write your shell commands below (e.g. cd domains; ll):\n\ncd domains\nll\n`
  );
  const [category, setCategory] = useState<string>('Custom');
  const [direction, setDirection] = useState<'horizontal' | 'vertical'>('horizontal');
  const [isRunning, setIsRunning] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const consoleBottomRef = useRef<HTMLDivElement>(null);

  // Load existing macro if sshMacroId is provided
  useEffect(() => {
    if (tab.sshMacroId) {
      const saved = localStorage.getItem('filepilot_ssh_macros');
      if (saved) {
        try {
          const list: MacroSnippet[] = JSON.parse(saved);
          const found = list.find((m) => m.id === tab.sshMacroId);
          if (found) {
            setMacroId(found.id);
            setScriptName(found.label);
            setCode(found.command);
            setCategory(found.category || 'Custom');
          }
        } catch (err) {
          console.error('Failed to parse macros:', err);
        }
      }
    }
  }, [tab.sshMacroId]);

  // Scroll to bottom of logs on updates
  useEffect(() => {
    consoleBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  // Stop listening to the PTY when the pane unmounts mid-run.
  const unlistenRef = useRef<(() => void) | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      unlistenRef.current?.();
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, []);

  const finishRun = () => {
    unlistenRef.current?.();
    unlistenRef.current = null;
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = null;
    setIsRunning(false);
  };

  const handleSave = () => {
    const label = scriptName.trim() || 'Untitled SSH Macro';
    const saved = localStorage.getItem('filepilot_ssh_macros');
    let list: MacroSnippet[] = [];
    if (saved) {
      try {
        list = JSON.parse(saved);
      } catch {}
    }

    let targetId = macroId;
    if (!targetId) {
      targetId = crypto.randomUUID();
      setMacroId(targetId);
      // Link the tab to the new macro (without mutating store state in place).
      const newId = targetId;
      useFileSystemStore.setState((s) => ({
        tabs: s.tabs.map((t) => (t.id === tab.id ? { ...t, sshMacroId: newId, title: `SSH Macro: ${label}` } : t)),
      }));
    }

    const existingIdx = list.findIndex((m) => m.id === targetId);
    const item: MacroSnippet = {
      id: targetId,
      label,
      command: code,
      category,
    };

    if (existingIdx >= 0) {
      list[existingIdx] = item;
    } else {
      list.push(item);
    }

    saveDurable('filepilot_ssh_macros', JSON.stringify(list));
    setLogs((prev) => [...prev, `💾 [INFO] Macro "${label}" saved successfully.`]);
  };

  const handleRun = async () => {
    const activeSshTabId = useFileSystemStore.getState().activeSshTabId;
    const activeConnection = useConnectionStore.getState().activeConnection;

    if (!activeSshTabId || !activeConnection) {
      setLogs(['❌ [ERROR] Macro execution aborted: No active SSH terminal session. Focus a terminal tab first.']);
      return;
    }

    // Comments (#) and blank lines are skipped.
    const lines = code
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));

    if (lines.length === 0) {
      setLogs(['⚠️ [WARNING] No valid executable commands found in script.']);
      return;
    }

    setLogs([`🚀 [START] Executing ${lines.length} command(s) on ${activeConnection.host}...`]);
    setIsRunning(true);

    // Completion marker printed after the last command, with its exit status.
    // It is assembled by printf so the terminal's echo of the typed line
    // ("__FP_DONE <id>") can never be mistaken for the marker itself.
    const runId = Math.random().toString(36).slice(2, 10);
    const marker = `__FP_DONE_${runId}`;
    const markerRe = new RegExp(`${marker} (\\d+)`);
    const ansi = /\x1b\[[0-9;?]*[a-zA-Z]/g;
    let buffer = '';

    try {
      const { listen } = await import('@tauri-apps/api/event');
      // Listen before writing so no output is missed.
      unlistenRef.current = await listen<number[]>(`ssh-stdout:${activeSshTabId}`, (event) => {
        const text = new TextDecoder().decode(new Uint8Array(event.payload));
        buffer = (buffer + text).slice(-4096);
        const visible = text
          .replace(ansi, '')
          .replace(/\r/g, '')
          .split('\n')
          .filter((l) => !l.includes('__FP_DONE'))
          .join('\n');
        if (visible.trim()) setLogs((prev) => [...prev, visible]);

        const m = markerRe.exec(buffer.replace(ansi, ''));
        if (m) {
          const status = parseInt(m[1], 10);
          setLogs((prev) => [
            ...prev,
            status === 0
              ? '✅ [SUCCESS] Macro finished (last command exited with status 0).'
              : `❌ [FAILED] Macro finished; the last command exited with status ${status}.`,
          ]);
          finishRun();
        }
      });

      const sequence = lines.join('\n') + `\nprintf '%s_%s %s\\n' __FP_DONE ${runId} "$?"\n`;
      await invoke('write_ssh_input', {
        tabId: activeSshTabId,
        data: Array.from(new TextEncoder().encode(sequence)),
      });

      // Already finished while the write was in flight.
      if (!unlistenRef.current) return;
      // Long-running commands are fine; just stop waiting after 10 minutes.
      timeoutRef.current = setTimeout(() => {
        setLogs((prev) => [
          ...prev,
          '⏱️ [INFO] Stopped waiting after 10 minutes; the commands may still be running in the terminal.',
        ]);
        finishRun();
      }, 10 * 60 * 1000);
    } catch (err) {
      setLogs((prev) => [...prev, `❌ [PTY WRITE ERROR] ${String(err)}`]);
      finishRun();
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-surface-1 text-text-primary">
      <SplitPane direction={direction} initialSize={direction === 'horizontal' ? 60 : 350} minSize={200}>
        {/* Left Panel: Monaco Code Editor */}
        <div className="flex flex-col w-full h-full min-w-0 bg-surface-1">
          {/* Header toolbar */}
          <div className="p-3 border-b border-border bg-surface-0 flex items-center justify-between shrink-0 select-none">
            <div className="flex items-center gap-2">
              <FileCode size={13} className="text-[#00b857]" />
              <input
                type="text"
                value={scriptName}
                onChange={(e) => setScriptName(e.target.value)}
                className="bg-surface-0 text-text-primary text-[11px] rounded-lg px-2.5 py-1.5 border border-border focus:outline-none focus:border-[#00b857] min-w-[200px] font-semibold"
                placeholder="Macro Name"
              />
              <Select
                value={category}
                onChange={setCategory}
                size="sm"
                fullWidth={false}
                aria-label="Category"
                options={[
                  { value: 'Custom', label: 'Custom' },
                  { value: 'Monitor', label: 'Monitor' },
                  { value: 'Network', label: 'Network' },
                  { value: 'Admin', label: 'Admin' },
                ]}
              />
              <button
                onClick={handleSave}
                className="px-3 py-1.5 rounded-lg bg-surface-1 hover:bg-surface-hover text-text-primary border border-border hover:border-[#00b857]/45 font-bold text-[11px] cursor-pointer flex items-center gap-1.5 transition-all"
              >
                <Save size={11} className="text-[#00b857]" />
                <span>Save Macro</span>
              </button>
            </div>

            {/* Split layout switchers */}
            <div className="flex items-center bg-surface-0 border border-border rounded-lg p-0.5">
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

          {/* Monaco Editor */}
          <div className="flex-1 min-h-0 bg-surface-1">
            <Editor
              height="100%"
              defaultLanguage="shell"
              value={code}
              theme={appTheme === 'light' ? 'light' : 'vs-dark'}
              onChange={(val) => setCode(val || '')}
              options={{
                minimap: { enabled: false },
                fontSize: 11.5,
                fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
                lineNumbersMinChars: 3,
                automaticLayout: true,
                scrollbar: {
                  vertical: 'visible',
                  horizontal: 'visible',
                },
              }}
            />
          </div>

          {/* Bottom Execution Bar */}
          <div className="p-3 border-t border-border bg-surface-0/40 flex items-center justify-between shrink-0 select-none">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400 font-medium">
              <HelpCircle size={12} className="text-emerald-500" />
              <span>Shell commands are sent directly to the active SSH console stream tab.</span>
            </div>
            <button
              onClick={handleRun}
              disabled={isRunning}
              className={`px-4 py-1.5 rounded-lg font-extrabold border-none cursor-pointer flex items-center gap-1.5 transition-all text-xs active:scale-98
                ${
                  isRunning
                    ? 'bg-text-muted/40 text-slate-400 cursor-not-allowed opacity-50'
                    : 'bg-[#00b857] text-white hover:bg-[#00a34b] hover:shadow-[0_0_15px_rgba(0,184,87,0.4)]'
                }`}
            >
              <Play size={12} className={isRunning ? 'animate-spin' : ''} />
              <span>{isRunning ? 'Running Commands...' : 'Run Macro'}</span>
            </button>
          </div>
        </div>

        {/* Right Panel: Live execution outputs */}
        <div className="flex flex-col w-full h-full min-w-0 bg-surface-0">
          {/* Header */}
          <div className="px-4 py-2.5 border-b border-border bg-surface-1 flex items-center justify-between shrink-0 select-none">
            <div className="flex items-center gap-1.5">
              <Terminal size={13} className="text-[#00b857]" />
              <span className="text-[11px] font-black text-text-primary uppercase tracking-wider">Console Output Feed</span>
            </div>
            <button
              onClick={() => setLogs([])}
              className="text-[11px] font-bold text-slate-400 hover:text-white bg-transparent border-none cursor-pointer"
            >
              Clear
            </button>
          </div>

          {/* Output lines */}
          <div className="flex-1 overflow-y-auto p-3 font-mono text-[11px] space-y-1.5 scrollbar-thin scrollbar-thumb-[#113243]">
            {logs.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-slate-400 gap-1.5 select-none">
                <Terminal size={18} className="opacity-25" />
                <span className="text-[11px] italic">Console feed is empty</span>
              </div>
            ) : (
              logs.map((log, i) => (
                <div
                  key={i}
                  className={`leading-relaxed whitespace-pre-wrap ${
                    log.startsWith('❌')
                      ? 'text-red-400'
                      : log.startsWith('🔄')
                        ? 'text-cyan-400'
                        : log.startsWith('✅')
                          ? 'text-green-400'
                          : log.startsWith('💾')
                            ? 'text-indigo-400'
                            : 'text-text-primary'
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
