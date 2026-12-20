import { useState } from 'react';
import { recordRenames } from '../../lib/undo';
import { Type, ShieldAlert, Loader2, RefreshCw } from 'lucide-react';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { useConnectionStore } from '../../stores/connectionStore';
import * as api from '../../lib/tauri-api';
import { canSudo, isPermissionError, sudoRename } from '../../lib/sudoUpload';

interface BatchRenameModalProps {
  isOpen: boolean;
  onClose: () => void;
  pane: 'local' | 'remote';
  selectedPaths: string[];
}

export function BatchRenameModal({ isOpen, onClose, pane, selectedPaths }: BatchRenameModalProps) {
  const activeConnection = useConnectionStore((s) => s.activeConnection);
  const leftConnectionId = useFileSystemStore((s) => s.leftConnectionId);
  const connectionId = pane === 'local' ? (leftConnectionId || 'local') : activeConnection?.connection_id || '';

  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [isRegex, setIsRegex] = useState(false);
  const [prefixText, setPrefixText] = useState('');
  const [suffixText, setSuffixText] = useState('');
  const [caseTransform, setCaseTransform] = useState<'none' | 'lower' | 'upper' | 'title'>('none');
  const [enableSequence, setEnableSequence] = useState(false);
  const [sequenceStart, setSequenceStart] = useState(1);
  const [sequenceStep, setSequenceStep] = useState(1);
  const [sequencePadding, setSequencePadding] = useState(2);

  const [renaming, setRenaming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen || selectedPaths.length === 0) return null;

  const getFilename = (path: string) => path.split(/[/\\]/).pop() || '';
  const getDir = (path: string) => path.slice(0, path.length - getFilename(path).length);

  // Apply transforms to compute preview names
  const previewItems = selectedPaths.map((path, idx) => {
    const originalName = getFilename(path);
    let name = originalName;

    // 1. Find & Replace
    if (findText) {
      if (isRegex) {
        try {
          const regex = new RegExp(findText, 'g');
          name = name.replace(regex, replaceText);
        } catch {
          // Ignore invalid regex
        }
      } else {
        name = name.split(findText).join(replaceText);
      }
    }

    // 2. Case Transform
    if (caseTransform === 'lower') {
      name = name.toLowerCase();
    } else if (caseTransform === 'upper') {
      name = name.toUpperCase();
    } else if (caseTransform === 'title') {
      name = name.replace(/\b\w/g, (c) => c.toUpperCase());
    }

    // 3. Prefix & Suffix
    name = prefixText + name + suffixText;

    // 4. Number Sequence
    if (enableSequence) {
      const num = sequenceStart + idx * sequenceStep;
      const pad = String(num).padStart(sequencePadding, '0');
      const dotIdx = name.lastIndexOf('.');
      if (dotIdx > 0) {
        name = name.slice(0, dotIdx) + '_' + pad + name.slice(dotIdx);
      } else {
        name = name + '_' + pad;
      }
    }

    const dir = getDir(path);
    const newPath = dir + name;

    return {
      originalPath: path,
      originalName,
      newName: name,
      newPath,
    };
  });

  // Refuse names that would collide or are not valid file names, so a batch
  // never overwrites files or stops half-way.
  const validationError = (() => {
    const changed = previewItems.filter((i) => i.originalName !== i.newName);
    for (const item of previewItems) {
      if (!item.newName.trim()) return `"${item.originalName}" would get an empty name.`;
      if (/[/\\]/.test(item.newName)) return `"${item.newName}" contains a path separator.`;
    }
    const seen = new Set<string>();
    for (const item of previewItems) {
      if (seen.has(item.newPath)) return `Two items would both be named "${item.newName}".`;
      seen.add(item.newPath);
    }
    const sources = new Set(selectedPaths);
    const existing = (pane === 'local' ? useFileSystemStore.getState().localEntries : useFileSystemStore.getState().remoteEntries)
      .map((e) => e.path)
      .filter((p) => !sources.has(p));
    const clash = changed.find((i) => existing.includes(i.newPath));
    if (clash) return `"${clash.newName}" already exists.`;
    if (changed.some((i) => sources.has(i.newPath))) {
      return 'A new name matches another selected item; rename in two steps.';
    }
    return null;
  })();

  const handleRename = async () => {
    if (validationError) {
      setError(validationError);
      return;
    }
    setRenaming(true);
    setError(null);

    const failures: string[] = [];
    const done: { from: string; to: string }[] = [];
    const refused: { from: string; to: string; name: string; err: unknown }[] = [];
    for (const item of previewItems) {
      if (item.originalName === item.newName) continue;
      try {
        await api.renameEntry(connectionId, item.originalPath, item.newPath);
        done.push({ from: item.originalPath, to: item.newPath });
      } catch (err) {
        if (canSudo(connectionId) && isPermissionError(err)) refused.push({ from: item.originalPath, to: item.newPath, name: item.originalName, err });
        else failures.push(`${item.originalName}: ${err}`);
      }
    }
    // Refused for permission on an SSH server: one offer of sudo for all of them.
    if (refused.length) {
      if (await sudoRename(connectionId, refused)) done.push(...refused.map(({ from, to }) => ({ from, to })));
      else failures.push(...refused.map((r) => `${r.name}: ${r.err}`));
    }
    // Ctrl+Z puts the old names back (Settings → Safety).
    recordRenames(connectionId, done);
    const fs = useFileSystemStore.getState();
    await (pane === 'local' ? fs.refreshLocal() : fs.refreshRemote(connectionId)).catch(() => {});
    setRenaming(false);
    if (failures.length > 0) {
      setError(`Could not rename ${failures.length} item(s):\n${failures.join('\n')}`);
    } else {
      onClose();
    }
  };

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="relative flex flex-col w-full max-w-2xl bg-surface-1 border border-border rounded-xl shadow-2xl overflow-hidden p-6 text-xs text-text-primary animate-fade-in max-h-[85vh]">
        {/* Header */}
        <div className="flex items-center gap-2 mb-4 border-b border-border pb-3">
          <Type size={16} className="text-brand-400" />
          <h3 className="text-sm font-bold">Batch rename ({selectedPaths.length} {selectedPaths.length === 1 ? 'item' : 'items'})</h3>
        </div>

        {/* Options Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4 overflow-y-auto pr-1">
          {/* Left panel: replace/case */}
          <div className="space-y-3">
            <div className="bg-surface-2 p-3 rounded-lg border border-border space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-text-secondary uppercase text-[11px]">Find & Replace</span>
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isRegex}
                    onChange={(e) => setIsRegex(e.target.checked)}
                    className="rounded border-border bg-surface-3 text-brand-600 focus:ring-brand-500/30"
                  />
                  <span className="text-[11px] text-text-muted">Regex</span>
                </label>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="Find text..."
                  value={findText}
                  onChange={(e) => setFindText(e.target.value)}
                  className="flex-1 min-w-0 w-full bg-surface-3 border border-border rounded px-2 py-1 text-xs focus:outline-none focus:border-brand-500"
                />
                <input
                  type="text"
                  placeholder="Replace with..."
                  value={replaceText}
                  onChange={(e) => setReplaceText(e.target.value)}
                  className="flex-1 min-w-0 w-full bg-surface-3 border border-border rounded px-2 py-1 text-xs focus:outline-none focus:border-brand-500"
                />
              </div>
            </div>

            <div className="bg-surface-2 p-3 rounded-lg border border-border space-y-2">
              <span className="block font-semibold text-text-secondary uppercase text-[11px]">Case Transformation</span>
              <div className="grid grid-cols-4 gap-1">
                {(['none', 'lower', 'upper', 'title'] as const).map((t) => (
                  <button
                    key={t}
                    onClick={() => setCaseTransform(t)}
                    className={`py-1 rounded border text-[11px] font-medium capitalize cursor-pointer border-none
                      ${caseTransform === t
                        ? 'bg-brand-500 text-white font-semibold'
                        : 'bg-surface-3 text-text-secondary hover:bg-surface-hover'
                      }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Right panel: prefix/suffix/sequence */}
          <div className="space-y-3">
            <div className="bg-surface-2 p-3 rounded-lg border border-border space-y-2">
              <span className="block font-semibold text-text-secondary uppercase text-[11px]">Prefix & Suffix</span>
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="Prefix..."
                  value={prefixText}
                  onChange={(e) => setPrefixText(e.target.value)}
                  className="flex-1 min-w-0 w-full bg-surface-3 border border-border rounded px-2 py-1 text-xs focus:outline-none focus:border-brand-500"
                />
                <input
                  type="text"
                  placeholder="Suffix..."
                  value={suffixText}
                  onChange={(e) => setSuffixText(e.target.value)}
                  className="flex-1 min-w-0 w-full bg-surface-3 border border-border rounded px-2 py-1 text-xs focus:outline-none focus:border-brand-500"
                />
              </div>
            </div>

            <div className="bg-surface-2 p-3 rounded-lg border border-border space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-text-secondary uppercase text-[11px]">Number Sequencing</span>
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enableSequence}
                    onChange={(e) => setEnableSequence(e.target.checked)}
                    className="rounded border-border bg-surface-3 text-brand-600 focus:ring-brand-500/30"
                  />
                  <span className="text-[11px] text-text-muted">Enable</span>
                </label>
              </div>
              {enableSequence && (
                <div className="flex gap-2">
                  <div className="flex-1">
                    <span className="text-[11px] text-text-muted block mb-0.5">Start</span>
                    <input
                      type="number"
                      value={sequenceStart}
                      onChange={(e) => setSequenceStart(Number(e.target.value))}
                      className="w-full bg-surface-3 border border-border rounded px-2 py-1 text-xs focus:outline-none focus:border-brand-500"
                    />
                  </div>
                  <div className="flex-1">
                    <span className="text-[11px] text-text-muted block mb-0.5">Step</span>
                    <input
                      type="number"
                      value={sequenceStep}
                      onChange={(e) => setSequenceStep(Number(e.target.value))}
                      className="w-full bg-surface-3 border border-border rounded px-2 py-1 text-xs focus:outline-none focus:border-brand-500"
                    />
                  </div>
                  <div className="flex-1">
                    <span className="text-[11px] text-text-muted block mb-0.5">Digits</span>
                    <input
                      type="number"
                      value={sequencePadding}
                      onChange={(e) => setSequencePadding(Number(e.target.value))}
                      className="w-full bg-surface-3 border border-border rounded px-2 py-1 text-xs focus:outline-none focus:border-brand-500"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Preview List */}
        <div className="flex-1 min-h-[150px] border border-border rounded-lg overflow-hidden flex flex-col bg-surface-2 mb-4">
          <div className="flex items-center gap-2 px-3 py-1.5 bg-surface-3 border-b border-border font-semibold text-[11px] text-text-muted uppercase tracking-wider">
            <span className="flex-1">Original Name</span>
            <span className="w-6 text-center">→</span>
            <span className="flex-1 text-left">New Name</span>
          </div>
          <div className="flex-1 overflow-y-auto divide-y divide-border max-h-[220px]">
            {previewItems.map((item) => (
              <div key={item.originalPath} className="flex items-center gap-2 px-3 py-1.5 hover:bg-surface-3/30">
                <span className="flex-1 truncate text-text-secondary">{item.originalName}</span>
                <span className="w-6 text-center text-text-muted">→</span>
                <span className={`flex-1 truncate font-medium ${item.originalName !== item.newName ? 'text-brand-500 dark:text-brand-300' : 'text-text-muted'}`}>
                  {item.newName}
                </span>
              </div>
            ))}
          </div>
        </div>

        {(error || validationError) && (
          <div className="mb-3 flex items-start gap-1.5 text-accent-red font-medium">
            <ShieldAlert size={12} className="shrink-0 mt-0.5" />
            <span className="whitespace-pre-wrap">{error || validationError}</span>
          </div>
        )}

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
          <button
            onClick={onClose}
            disabled={renaming}
            className="px-4 py-1.5 rounded-lg text-xs font-semibold hover:bg-surface-3 text-text-secondary transition-colors border-none bg-transparent cursor-pointer"
          >
            Cancel
          </button>
          <button
            onClick={handleRename}
            disabled={renaming || !!validationError}
            className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-bold bg-brand-500 hover:bg-brand-600 text-white disabled:opacity-50 transition-all border-none cursor-pointer"
          >
            {renaming ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <RefreshCw size={12} />
            )}
            <span>Rename Items</span>
          </button>
        </div>
      </div>
    </div>
  );
}
