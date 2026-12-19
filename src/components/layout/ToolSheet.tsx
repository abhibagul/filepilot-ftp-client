/**
 * A tool (workflow, plugin page, guide, …) shown as a sheet over the place in
 * front. The files stay where they are, one key away: Esc, a click beside the
 * sheet or a click on any place in the tab strip brings them back.
 */
import { useEffect, type ReactNode } from 'react';
import { ArrowLeft, X } from 'lucide-react';
import { useFileSystemStore, type FileSystemTab } from '../../stores/fileSystemStore';

/** Keys typed into a field or an editor are theirs. */
function typing(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || !!el.closest('.monaco-editor, .xterm'));
}

export function ToolSheet({ tab, placeName, icon, children }: { tab: FileSystemTab; placeName: string; icon: ReactNode; children: ReactNode }) {
  const close = () => useFileSystemStore.getState().closeSheet();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Dialogs and menus inside the tool handle Escape first.
      if (e.key !== 'Escape' || e.defaultPrevented || typing(e.target)) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"], [role="menu"]')) return;
      e.preventDefault();
      close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="absolute inset-0 z-30 flex">
      {/* Beside the sheet: the files, dimmed; a click there brings them back */}
      <button type="button" aria-label={`Back to ${placeName}`} onClick={close} className="w-[max(48px,9%)] shrink-0 bg-black/35 border-none cursor-default" />
      <section
        role="dialog"
        aria-label={tab.title}
        className="flex-1 min-w-0 my-2 mr-2 flex flex-col rounded-xl border border-border-hover bg-surface-0 shadow-[0_24px_60px_rgba(0,0,0,0.45)] overflow-hidden animate-fade-in"
      >
        <header className="h-10 shrink-0 flex items-center gap-2 pl-3 pr-2 border-b border-border bg-surface-2">
          <span className="text-text-muted">{icon}</span>
          <h2 className="m-0 flex-1 min-w-0 truncate text-xs font-semibold text-text-primary">{tab.title}</h2>
          <button
            type="button"
            onClick={close}
            title="Back to the files (Esc)"
            className="h-7 px-2.5 rounded-md border border-border bg-surface-1 hover:bg-surface-hover text-[11px] font-semibold text-text-primary inline-flex items-center gap-1.5 cursor-pointer"
          >
            <ArrowLeft size={12} /> {placeName}
            <kbd className="ml-1 px-1 rounded border border-border text-[10px] text-text-muted font-mono">Esc</kbd>
          </button>
          <button
            type="button"
            onClick={() => useFileSystemStore.getState().closeTab(tab.id)}
            title="Close it"
            aria-label={`Close ${tab.title}`}
            className="w-7 h-7 rounded-md flex items-center justify-center text-text-muted hover:text-accent-red hover:bg-surface-hover border-none bg-transparent cursor-pointer"
          >
            <X size={13} />
          </button>
        </header>
        <div className="flex-1 min-h-0 flex flex-col">{children}</div>
      </section>
    </div>
  );
}
