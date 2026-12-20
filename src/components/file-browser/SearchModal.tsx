import { useState, useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Search, Loader2, Folder, X, Filter, FileCode } from 'lucide-react';
import { useFileSystemStore, getParentPath } from '../../stores/fileSystemStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { formatBytes } from '../../lib/formatters';
import { invoke } from '@tauri-apps/api/core';
import type { RemoteEntry } from '../../types/file';
import { FileEditorModal } from './FileEditorModal';
import { Select } from '../ui/Select';

interface SearchModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface ContentMatch {
  line_number: number;
  content: string;
}

interface ContentSearchResult {
  path: string;
  name: string;
  is_dir: boolean;
  matches: ContentMatch[];
  size: number;
  modified: number; // Unix timestamp
}

export function SearchModal({ isOpen, onClose }: SearchModalProps) {
  const { localPath, remotePath, navigateLocal, navigateRemote, leftConnectionId } = useFileSystemStore(useShallow((s) => ({ localPath: s.localPath, remotePath: s.remotePath, navigateLocal: s.navigateLocal, navigateRemote: s.navigateRemote, leftConnectionId: s.leftConnectionId })));
  // "Local" scope searches the left pane, which may itself be on a server.
  const leftConnId = leftConnectionId || 'local';
  const sessions = useConnectionStore((s) => s.sessions);

  const activeConnection = useConnectionStore((s) => s.activeConnection);

  const [scope, setScope] = useState<'local' | 'remote'>(activeConnection ? 'remote' : 'local');
  const [query, setQuery] = useState('');
  const [basePath, setBasePath] = useState(scope === 'local' ? localPath : remotePath);
  
  // Advanced search options
  const [matchTarget, setMatchTarget] = useState<'filename' | 'content' | 'both'>('filename');
  const [isRegex, setIsRegex] = useState(false);
  const [caseInsensitive, setCaseInsensitive] = useState(true);
  
  const lastConnectRequest = useConnectionStore((s) => s.lastConnectRequest);
  const leftIsSftp = !leftConnectionId || String(sessions[leftConnectionId]?.request.protocol || '').toLowerCase() === 'sftp';
  const isSftp = scope === 'local' ? leftIsSftp : !!lastConnectRequest && lastConnectRequest.protocol.toLowerCase() === 'sftp';

  useEffect(() => {
    if (!isSftp) {
      setMatchTarget('filename');
    }
  }, [isSftp]);
  
  const [showFilters, setShowFilters] = useState(false);
  const [minSize, setMinSize] = useState('');
  const [minSizeUnit, setMinSizeUnit] = useState<'B' | 'KB' | 'MB'>('KB');
  const [maxSize, setMaxSize] = useState('');
  const [maxSizeUnit, setMaxSizeUnit] = useState<'B' | 'KB' | 'MB'>('KB');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const [results, setResults] = useState<ContentSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // File editor modal state
  const [selectedEditorFile, setSelectedEditorFile] = useState<{
    path: string;
    name: string;
    initialLine?: number;
  } | null>(null);

  // Each time the dialog opens, start from the current folders/connection.
  useEffect(() => {
    if (!isOpen) return;
    const startScope = useConnectionStore.getState().activeConnection ? 'remote' : 'local';
    const fs = useFileSystemStore.getState();
    setScope(startScope);
    setBasePath(startScope === 'local' ? fs.localPath : fs.remotePath);
    setResults([]);
    setError(null);
  }, [isOpen]);

  const handleScopeChange = (newScope: 'local' | 'remote') => {
    setScope(newScope);
    setBasePath(newScope === 'local' ? localPath : remotePath);
    setResults([]);
    setError(null);
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;

    setSearching(true);
    setError(null);
    setResults([]);

    const connId = scope === 'local' ? leftConnId : activeConnection?.connection_id || '';
    if (scope === 'remote' && !connId) {
      setError('No active remote connection.');
      setSearching(false);
      return;
    }

    try {
      let finalResults: ContentSearchResult[] = [];

      // 1. Fetch Filename Matches
      if (matchTarget === 'filename' || matchTarget === 'both') {
        const matches: RemoteEntry[] = await invoke('search_files', {
          connectionId: connId,
          basePath,
          query: query.trim(),
        });
        
        const mapped = matches.map((m) => ({
          path: m.path,
          name: m.name,
          is_dir: m.entry_type === 'directory',
          matches: [],
          size: m.size || 0,
          modified: m.modified ? Math.floor(new Date(m.modified).getTime() / 1000) : 0,
        }));
        
        finalResults = [...finalResults, ...mapped];
      }

      // 2. Fetch File Content Matches
      if (matchTarget === 'content' || matchTarget === 'both') {
        const credentials = connId === 'local' ? null : useConnectionStore.getState().sshCredentials(connId);

        const matches: ContentSearchResult[] = await invoke('search_file_contents', {
          connectionId: connId,
          credentials,
          basePath,
          query: query.trim(),
          isRegex,
          caseInsensitive,
        });

        // Merge and avoid duplicate file path references
        for (const remoteMatch of matches) {
          const idx = finalResults.findIndex((r) => r.path === remoteMatch.path);
          if (idx !== -1) {
            finalResults[idx].matches = remoteMatch.matches;
          } else {
            finalResults.push(remoteMatch);
          }
        }
      }

      // 3. Client-side Metadata filtering
      let minBytes = 0;
      if (minSize) {
        minBytes = parseFloat(minSize);
        if (minSizeUnit === 'KB') minBytes *= 1024;
        else if (minSizeUnit === 'MB') minBytes *= 1024 * 1024;
      }

      let maxBytes = Infinity;
      if (maxSize) {
        maxBytes = parseFloat(maxSize);
        if (maxSizeUnit === 'KB') maxBytes *= 1024;
        else if (maxSizeUnit === 'MB') maxBytes *= 1024 * 1024;
      }

      const startUnix = startDate ? Math.floor(new Date(startDate).getTime() / 1000) : 0;
      const endUnix = endDate ? Math.floor(new Date(endDate).getTime() / 1000) + 86400 : Infinity;

      const filtered = finalResults.filter((item) => {
        // Only apply size filters on files (skip directory size checks)
        if (!item.is_dir) {
          if (minBytes > 0 && item.size < minBytes) return false;
          if (maxBytes !== Infinity && item.size > maxBytes) return false;
        }

        // Apply date limits if timestamps are valid
        if (item.modified > 0) {
          if (item.modified < startUnix) return false;
          if (item.modified > endUnix) return false;
        }

        return true;
      });

      setResults(filtered);
    } catch (err) {
      setError(String(err));
    } finally {
      setSearching(false);
    }
  };

  const handleResultDoubleClick = async (entry: ContentSearchResult) => {
    const parentDir = entry.is_dir ? entry.path : getParentPath(entry.path, scope === 'local' && !leftConnectionId);

    const connId = scope === 'local' ? leftConnId : activeConnection?.connection_id || '';

    try {
      if (scope === 'local') {
        await navigateLocal(parentDir);
      } else if (connId) {
        await navigateRemote(connId, parentDir);
      }
      onClose();
    } catch (err) {
      setError('Failed to navigate: ' + err);
    }
  };

  const handleLineClick = (entry: ContentSearchResult, lineNum: number) => {
    setSelectedEditorFile({
      path: entry.path,
      name: entry.name,
      initialLine: lineNum,
    });
  };

  if (!isOpen) return null;

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="absolute inset-0 bg-transparent" onClick={onClose} />
      <div className="relative flex flex-col w-full max-w-3xl h-[min(600px,calc(100vh-2rem-var(--titlebar-h,0px)))] bg-surface-1 border border-border rounded-xl shadow-2xl overflow-hidden animate-fade-in text-xs select-none" onClick={(e) => e.stopPropagation()}>
        
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 bg-surface-2 border-b border-border shrink-0">
          <div className="flex items-center gap-2 text-text-primary font-bold">
            <Search size={15} className="text-[#00b857]" />
            <span>Search Workspace Contents & Files</span>
          </div>
          <button aria-label="Close"
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-surface-hover text-text-secondary hover:text-text-primary transition-colors border-none bg-transparent cursor-pointer"
          >
            <X size={15} />
          </button>
        </div>

        {/* Search configuration form */}
        <form onSubmit={handleSearch} className="p-5 border-b border-border bg-surface-2/30 flex flex-col gap-3.5 shrink-0 text-left">
          
          {/* Base scopes & directories */}
          <div className="flex items-center gap-4 flex-wrap">
            <div className="flex flex-col gap-1.5 shrink-0">
              <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider">Search Scope</span>
              <div className="flex bg-surface-0 border border-border rounded-lg p-0.5">
                <button
                  type="button"
                  onClick={() => handleScopeChange('local')}
                  className={`px-3.5 py-1.5 rounded-md text-xs font-semibold cursor-pointer border-none transition-colors ${
                    scope === 'local' ? 'bg-[#00b857] text-white shadow-sm' : 'text-text-secondary bg-transparent hover:text-text-primary'
                  }`}
                >
                  Local
                </button>
                <button
                  type="button"
                  disabled={!activeConnection}
                  onClick={() => handleScopeChange('remote')}
                  className={`px-3.5 py-1.5 rounded-md text-xs font-semibold disabled:opacity-45 cursor-pointer border-none transition-colors ${
                    scope === 'remote' ? 'bg-[#00b857] text-white shadow-sm' : 'text-text-secondary bg-transparent hover:text-text-primary'
                  }`}
                >
                  Remote
                </button>
              </div>
            </div>

            <div className="flex-1 min-w-[200px] flex flex-col gap-1.5">
              <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider">Search Directory</span>
              <input
                type="text"
                value={basePath}
                onChange={(e) => setBasePath(e.target.value)}
                className="w-full px-3 py-2 bg-surface-1 border border-border hover:border-border-hover rounded-lg text-text-primary focus:outline-none focus:border-[#00b857] font-mono shadow-inner-sm transition-all"
              />
            </div>

            <div className="flex flex-col gap-1.5 shrink-0">
              <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider">Match Target</span>
              <Select
                value={matchTarget}
                onChange={(v) => setMatchTarget(v as any)}
                fullWidth={false}
                aria-label="Search in"
                options={[
                  { value: 'filename', label: 'File names' },
                  { value: 'content', label: 'File contents', description: isSftp ? undefined : 'SFTP only', disabled: !isSftp },
                  { value: 'both', label: 'Names and contents', description: isSftp ? undefined : 'SFTP only', disabled: !isSftp },
                ]}
              />
            </div>
          </div>

          {/* Text controls and inputs */}
          <div className="flex items-center gap-3">
            <div className="flex-1 relative flex items-center">
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={matchTarget === 'filename' ? "Search by file or folder name..." : "Search text inside files..."}
                className="w-full pl-3 pr-20 py-2 bg-surface-1 border border-border hover:border-border-hover rounded-lg text-text-primary focus:outline-none focus:border-[#00b857] shadow-inner-sm transition-all"
              />
              <div className="absolute right-2 flex items-center gap-2">
                <label className="flex items-center gap-1 cursor-pointer hover:text-text-primary text-text-secondary">
                  <input
                    type="checkbox"
                    checked={!caseInsensitive}
                    onChange={(e) => setCaseInsensitive(!e.target.checked)}
                    className="accent-[#00b857] cursor-pointer"
                  />
                  <span className="text-[11px] font-bold">Aa</span>
                </label>
                <label className="flex items-center gap-1 cursor-pointer hover:text-text-primary text-text-secondary">
                  <input
                    type="checkbox"
                    checked={isRegex}
                    onChange={(e) => setIsRegex(e.target.checked)}
                    className="accent-[#00b857] cursor-pointer"
                  />
                  <span className="text-[11px] font-bold">.*</span>
                </label>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowFilters(!showFilters)}
              className={`p-2 rounded-lg border transition-colors flex items-center justify-center cursor-pointer ${
                showFilters ? 'bg-surface-2 text-[#00b857] border-[#00b857]' : 'bg-surface-1 text-text-secondary border-border hover:bg-surface-hover'
              }`}
              title="Toggle Advanced Filters"
            >
              <Filter size={14} />
            </button>

            <button
              type="submit"
              disabled={searching || !query.trim()}
              className="flex items-center gap-1.5 px-5 py-2 bg-[#00b857] hover:bg-[#009b46] disabled:opacity-50 text-white font-bold rounded-lg shadow-sm border-none cursor-pointer transition-all shrink-0"
            >
              {searching ? (
                <>
                  <Loader2 size={12} className="animate-spin" />
                  <span>Searching...</span>
                </>
              ) : (
                <>
                  <Search size={12} />
                  <span>Search</span>
                </>
              )}
            </button>
          </div>

          {/* Advanced filters collapsible section */}
          {showFilters && (
            <div className="grid grid-cols-3 gap-3 p-3 bg-surface-2 border border-border rounded-lg animate-slide-down">
              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider">Min File Size</span>
                <div className="flex gap-1">
                  <input
                    type="number"
                    value={minSize}
                    onChange={(e) => setMinSize(e.target.value)}
                    className="flex-1 px-2 py-1 bg-surface-1 border border-border rounded text-text-primary focus:outline-none"
                    placeholder="e.g. 10"
                  />
                  <Select
                    value={minSizeUnit}
                    onChange={(v) => setMinSizeUnit(v as any)}
                    size="sm"
                    fullWidth={false}
                    aria-label="Minimum size unit"
                    options={[{ value: 'B', label: 'B' }, { value: 'KB', label: 'KB' }, { value: 'MB', label: 'MB' }]}
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider">Max File Size</span>
                <div className="flex gap-1">
                  <input
                    type="number"
                    value={maxSize}
                    onChange={(e) => setMaxSize(e.target.value)}
                    className="flex-1 px-2 py-1 bg-surface-1 border border-border rounded text-text-primary focus:outline-none"
                    placeholder="e.g. 500"
                  />
                  <Select
                    value={maxSizeUnit}
                    onChange={(v) => setMaxSizeUnit(v as any)}
                    size="sm"
                    fullWidth={false}
                    aria-label="Maximum size unit"
                    options={[{ value: 'B', label: 'B' }, { value: 'KB', label: 'KB' }, { value: 'MB', label: 'MB' }]}
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider">Date Modified Bounds</span>
                <div className="flex items-center gap-1">
                  <input
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="w-1/2 px-2 py-1 bg-surface-1 border border-border rounded text-[11px] text-text-primary focus:outline-none cursor-pointer"
                  />
                  <span className="text-text-muted text-[11px]">to</span>
                  <input
                    type="date"
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="w-1/2 px-2 py-1 bg-surface-1 border border-border rounded text-[11px] text-text-primary focus:outline-none cursor-pointer"
                  />
                </div>
              </div>
            </div>
          )}
        </form>

        {/* Results layout */}
        <div className="flex-1 overflow-y-auto p-4 bg-surface-1 text-left select-text text-text-primary">
          {error && (
            <div className="text-red-500 p-4 text-center font-bold">
              Error execution: {error}
            </div>
          )}

          {!searching && !error && results.length === 0 && (
            <div className="text-slate-400 p-12 text-center font-semibold select-none flex flex-col items-center justify-center gap-2">
              <Search size={22} className="opacity-30" />
              <span>{query.trim() ? 'No matching files found.' : 'Enter a search query above.'}</span>
            </div>
          )}

          {results.length > 0 && (
            <div className="flex flex-col gap-2">
              <div className="px-2 py-1 text-[11px] text-text-muted font-bold uppercase tracking-wider border-b border-border select-none">
                Double-click file to navigate. Click line pills to open file at that line.
              </div>

              {results.map((r) => (
                <div key={r.path} className="border border-border rounded-lg overflow-hidden bg-surface-3">
                  {/* File card header */}
                  <div
                    onDoubleClick={() => handleResultDoubleClick(r)}
                    className="flex items-center gap-3 px-3 py-2 bg-surface-2 border-b border-border cursor-pointer hover:bg-surface-hover transition-colors"
                  >
                    {r.is_dir ? (
                      <Folder size={14} className="text-[#00b857] shrink-0" />
                    ) : (
                      <FileCode size={14} className="text-[#00b857] shrink-0" />
                    )}
                    <div className="flex-1 min-w-0 flex flex-col">
                      <span className="font-bold text-text-primary truncate">{r.name}</span>
                      <span className="text-[11px] text-text-muted font-mono truncate">{r.path}</span>
                    </div>
                    {r.size > 0 && (
                      <span className="text-[11px] text-text-secondary font-bold font-mono shrink-0 select-none">
                        {formatBytes(r.size)}
                      </span>
                    )}
                  </div>

                  {/* Context matches table */}
                  {r.matches && r.matches.length > 0 && (
                    <div className="divide-y divide-border bg-surface-1 font-mono text-[11px]">
                      {r.matches.map((m) => (
                        <div
                          key={m.line_number}
                          onClick={() => handleLineClick(r, m.line_number)}
                          className="flex items-start gap-3 px-4 py-1.5 hover:bg-surface-hover cursor-pointer transition-colors"
                        >
                          <span className="px-1.5 py-0.5 rounded bg-[#00b857]/20 text-[#00b857] text-[11px] font-bold select-none shrink-0">
                            L{m.line_number}
                          </span>
                          <span className="text-text-primary truncate leading-relaxed">
                            {m.content}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Editor Modal wrapper */}
      {selectedEditorFile && (
        <FileEditorModal
          isOpen={true}
          onClose={() => setSelectedEditorFile(null)}
          connectionId={scope === 'local' ? leftConnId : activeConnection?.connection_id || ''}
          filePath={selectedEditorFile.path}
          fileName={selectedEditorFile.name}
          initialLine={selectedEditorFile.initialLine}
        />
      )}
    </div>
  );
}
