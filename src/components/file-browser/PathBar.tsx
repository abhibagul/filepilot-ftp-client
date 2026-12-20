import { dialogOpen } from '../../lib/shortcuts';
import { useEffect, useRef, useState } from 'react';
import { Breadcrumbs } from './Breadcrumbs';

interface PathBarProps {
  path: string;
  onNavigate: (path: string) => void;
  placeholder?: string;
}

/**
 * The folder path as clickable breadcrumbs; clicking the empty part of the
 * bar (or Ctrl+L while the pane is focused) turns it into a text box to type
 * a path. Enter goes there, Escape or leaving the box cancels.
 */
export function PathBar({ path, onNavigate, placeholder }: PathBarProps) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(path);
  const inputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!editing) setText(path);
  }, [path, editing]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  // Ctrl+L edits the path of the pane the keyboard focus is in.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const isEditKey = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'l' || e.key === 'L');
      if (!isEditKey) return;
      const pane = rootRef.current?.closest('[data-pane]');
      if (!pane || !(pane as HTMLElement).dataset.focused || dialogOpen()) return;
      e.preventDefault();
      setEditing(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /** Back to the pane's file list after typing a path (or giving up). */
  const backToList = () => {
    requestAnimationFrame(() =>
      rootRef.current?.closest('[data-pane]')?.querySelector<HTMLElement>('[data-file-list]')?.focus()
    );
  };

  const commit = () => {
    setEditing(false);
    const target = text.trim();
    if (target && target !== path) onNavigate(target);
    backToList();
  };

  return (
    <div
      ref={rootRef}
      onClick={(e) => {
        if (!editing && !(e.target as HTMLElement).closest('button')) setEditing(true);
      }}
      title={editing ? undefined : 'Click to type a path (Ctrl+L)'}
      className={`flex-1 min-w-0 flex items-center h-7 rounded-md border transition-colors cursor-text ${
        editing
          ? 'bg-surface-1 border-brand-500/60'
          : 'bg-surface-1/60 border-border hover:border-border-hover'
      }`}
    >
      {editing ? (
        <input
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setText(path);
              setEditing(false);
              backToList();
            }
          }}
          onBlur={() => {
            setText(path);
            setEditing(false);
          }}
          spellCheck={false}
          placeholder={placeholder}
          aria-label="Folder path"
          className="flex-1 min-w-0 h-full bg-transparent border-none px-2 text-xs text-text-primary font-mono focus:outline-none"
        />
      ) : (
        <div className="flex-1 min-w-0 px-1">
          <Breadcrumbs path={path} onNavigate={onNavigate} />
        </div>
      )}
    </div>
  );
}
