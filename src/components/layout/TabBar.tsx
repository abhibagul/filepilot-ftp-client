import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Plus,
  X,
  Server,
  FileCode,
  HelpCircle,
  HardDrive,
  LayoutPanelLeft,
  BookOpen,
  SquareTerminal,
  ShieldAlert,
  ArrowLeft,
  ArrowRight,
  XSquare, Workflow, ArrowRightToLine,
  Puzzle,
} from 'lucide-react';
import { useFileSystemStore, type FileSystemTab } from '../../stores/fileSystemStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { isProduction, labelColor } from '../../lib/connectionMeta';
import { ContextMenu, type MenuItem } from './sidebar/ContextMenu';
import { tabActions } from './tabMenu';

const GAP = 4;
/** Pointer movement before a press becomes a drag. */
const DRAG_THRESHOLD = 5;

interface Drag {
  index: number;
  startX: number;
  dx: number;
  over: number;
  active: boolean;
  /** Left edge and width of every tab when the drag started. */
  rects: { left: number; width: number }[];
}

/** Keys from text fields, editors and terminals are theirs, not ours. */
function typingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || !!el.closest('.monaco-editor, .xterm'));
}

export const TabBar: React.FC = () => {
  const { tabs, activeTabId, setActiveTabId, addTab, closeTab, reorderTabs } = useFileSystemStore();
  const sessions = useConnectionStore((s) => s.sessions);
  const profiles = useConnectionStore((s) => s.profiles);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<(HTMLDivElement | null)[]>([]);
  /** The focusable tab inside each (its close button sits beside it). */
  const tabFocusRefs = useRef<(HTMLDivElement | null)[]>([]);

  const profileOf = (tab: FileSystemTab) => {
    const id = tab.connectionId ? sessions[tab.connectionId]?.profileId : null;
    return id ? profiles.find((p) => p.id === id) : undefined;
  };

  const titleOf = (tab: FileSystemTab) => {
    const p = profileOf(tab);
    if (p) return p.name;
    if ((tab.type ?? 'file-browser') === 'file-browser' && !tab.connectionId) return 'This computer';
    return tab.title;
  };

  // Keep the active tab visible.
  useLayoutEffect(() => {
    const i = tabs.findIndex((t) => t.id === activeTabId);
    tabRefs.current[i]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId, tabs.length]);

  const move = (from: number, to: number) => {
    if (to < 0 || to >= tabs.length || from === to) return;
    reorderTabs(from, to);
  };

  const closeMany = (ids: string[]) => {
    for (const id of ids) useFileSystemStore.getState().closeTab(id);
  };

  // Keyboard: Ctrl+T new, Ctrl+W close, Ctrl+(Shift+)Tab switch, Ctrl+Shift+PgUp/PgDn move.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const fs = useFileSystemStore.getState();
      const i = fs.tabs.findIndex((t) => t.id === fs.activeTabId);
      const key = e.key.toLowerCase();
      if (key === 'tab') {
        e.preventDefault();
        const next = (i + (e.shiftKey ? -1 : 1) + fs.tabs.length) % fs.tabs.length;
        fs.setActiveTabId(fs.tabs[next].id);
        return;
      }
      if (typingTarget(e.target)) return;
      if (key === 't' && !e.shiftKey) {
        e.preventDefault();
        fs.addTab();
      } else if (key === 'w' && !e.shiftKey && fs.tabs.length > 1) {
        e.preventDefault();
        fs.closeTab(fs.activeTabId);
      } else if (e.shiftKey && (e.key === 'PageUp' || e.key === 'PageDown')) {
        e.preventDefault();
        const to = i + (e.key === 'PageUp' ? -1 : 1);
        if (to >= 0 && to < fs.tabs.length) fs.reorderTabs(i, to);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ── Dragging with the pointer ─────────────────────────────────────────

  const onPointerDown = (e: React.PointerEvent, index: number, tab: FileSystemTab) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    setActiveTabId(tab.id);
    const rects = tabRefs.current.slice(0, tabs.length).map((el) => {
      const r = el?.getBoundingClientRect();
      return { left: r?.left ?? 0, width: r?.width ?? 0 };
    });
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ index, startX: e.clientX, dx: 0, over: index, active: false, rects });
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const raw = e.clientX - drag.startX;
    const active = drag.active || Math.abs(raw) > DRAG_THRESHOLD;
    if (!active) return;
    const { rects, index } = drag;
    const first = rects[0];
    const last = rects[rects.length - 1];
    // Keep the dragged tab within the strip.
    const minDx = first.left - rects[index].left;
    const maxDx = last.left + last.width - (rects[index].left + rects[index].width);
    const dx = Math.max(minDx, Math.min(maxDx, raw));
    // The drop place follows the pointer, even past either end of the strip.
    const center = rects[index].left + rects[index].width / 2 + raw;
    let over = index;
    for (let i = 0; i < rects.length; i++) {
      const mid = rects[i].left + rects[i].width / 2;
      if (i < index && center < mid) {
        over = i;
        break;
      }
      if (i > index && center > mid) over = i;
    }
    setDrag({ ...drag, dx, over, active: true });
  };

  const endDrag = () => {
    if (drag?.active && drag.over !== drag.index) move(drag.index, drag.over);
    setDrag(null);
  };

  const shiftFor = (i: number): number => {
    if (!drag?.active) return 0;
    if (i === drag.index) return drag.dx;
    const w = drag.rects[drag.index].width + GAP;
    if (drag.index < drag.over && i > drag.index && i <= drag.over) return -w;
    if (drag.index > drag.over && i >= drag.over && i < drag.index) return w;
    return 0;
  };

  const openMenu = (e: React.MouseEvent, tab: FileSystemTab, index: number) => {
    e.preventDefault();
    e.stopPropagation();
    const others = tabs.filter((t) => t.id !== tab.id).map((t) => t.id);
    const right = tabs.slice(index + 1).map((t) => t.id);
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        // What only this kind of tab can do (duplicate a folder tab, run a workflow, …).
        ...((own) => (own.length ? [...own, { kind: 'separator' } as MenuItem] : []))(tabActions(tab, profileOf(tab))),
        { kind: 'item', label: 'Move left', icon: <ArrowLeft size={12} />, onSelect: () => move(index, index - 1) },
        { kind: 'item', label: 'Move right', icon: <ArrowRight size={12} />, onSelect: () => move(index, index + 1) },
        { kind: 'separator' },
        ...(tabs.length > 1
          ? ([
              { kind: 'item', label: 'Close tab', icon: <X size={12} />, onSelect: () => closeTab(tab.id) },
              { kind: 'item', label: 'Close other tabs', icon: <XSquare size={12} />, onSelect: () => closeMany(others) },
              ...(right.length ? [{ kind: 'item', label: 'Close tabs to the right', icon: <ArrowRightToLine size={12} />, onSelect: () => closeMany(right) }] : []),
            ] as MenuItem[])
          : []),
      ],
    });
  };

  const iconOf = (tab: FileSystemTab, color?: string) => {
    const props = { size: 13, className: 'shrink-0', style: color ? { color } : undefined };
    switch (tab.type) {
      case 'macro-editor':
        return <FileCode {...props} />;
      case 'macro-docs':
        return <HelpCircle {...props} />;
      case 'plugin-panel':
        return <LayoutPanelLeft {...props} />;
      case 'plugin-details':
        return <Puzzle {...props} />;
      case 'plugin-docs':
        return <BookOpen {...props} />;
      case 'ssh-macro-editor':
        return <SquareTerminal {...props} />;
      case 'workflow-editor':
        return <Workflow {...props} />;
      default:
        return tab.connectionId ? <Server {...props} /> : <HardDrive {...props} />;
    }
  };

  return (
    <div
      data-region="Tabs"
      className="flex items-end bg-tabbar border-b border-border h-9 select-none w-full shrink-0 px-2 gap-1"
      onDoubleClick={(e) => {
        if (e.target === e.currentTarget || e.target === scrollRef.current) addTab();
      }}
    >
      <div
        ref={scrollRef}
        role="tablist"
        aria-label="Open tabs"
        className="flex items-end h-full min-w-0 overflow-x-auto overflow-y-hidden scrollbar-none"
        style={{ gap: GAP }}
        onWheel={(e) => {
          if (scrollRef.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) scrollRef.current.scrollLeft += e.deltaY;
        }}
      >
        {tabs.map((tab, index) => {
          const isActive = tab.id === activeTabId;
          const profile = profileOf(tab);
          const prod = isProduction(profile);
          const accent = prod ? '#ef4444' : labelColor(profile);
          const shift = shiftFor(index);
          const dragging = drag?.active && drag.index === index;
          // A divider after each tab, but not next to the front one.
          const divider = !isActive && tabs[index + 1]?.id !== activeTabId && index < tabs.length - 1;
          const title = titleOf(tab);
          const tooltip = profile
            ? `${profile.name} — ${tab.remotePath || '/'}${prod ? ' (production)' : ''}`
            : (tab.type ?? 'file-browser') === 'file-browser'
              ? tab.localPath
              : tab.title;
          return (
            <div
              key={tab.id}
              ref={(el) => {
                tabRefs.current[index] = el;
              }}
              role="presentation"
              title={tooltip}
              onPointerDown={(e) => onPointerDown(e, index, tab)}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={() => setDrag(null)}
              onAuxClick={(e) => {
                if (e.button === 1 && tabs.length > 1) {
                  e.preventDefault();
                  closeTab(tab.id);
                }
              }}
              onContextMenu={(e) => openMenu(e, tab, index)}
              style={{
                transform: shift ? `translateX(${shift}px)` : undefined,
                transition: dragging ? 'none' : 'transform 150ms ease',
                zIndex: dragging ? 20 : isActive ? 10 : undefined,
                // The front tab's top edge is its colour: the connection's, or green.
                borderTopColor: isActive ? accent || 'var(--color-brand-500)' : undefined,
              }}
              // Same height and top edge for every tab, so their titles line up;
              // the front one reaches 1 px further down, over the strip's line.
              className={`group relative flex items-center gap-1 pl-3 pr-1 rounded-t-lg text-xs cursor-default shrink min-w-[110px] max-w-[220px] border border-t-2 border-b-0 ${
                isActive
                  ? 'bg-surface-1 border-border text-text-primary font-semibold h-[34px] -mb-px pb-px'
                  : 'h-[33px] bg-transparent border-transparent text-text-secondary hover:bg-surface-1/50 hover:text-text-primary'
              } ${dragging ? 'shadow-lg ring-1 ring-brand-500/40 !bg-surface-1' : ''}`}
            >
              {!isActive && accent && <span aria-hidden className="absolute left-2.5 right-2.5 top-0 h-[2px] rounded-full opacity-70" style={{ background: accent }} />}
              {divider && <span aria-hidden className="absolute right-[-3px] top-2 bottom-2 w-px bg-border group-hover:opacity-0" />}
              <div
                ref={(el) => {
                  tabFocusRefs.current[index] = el;
                }}
                role="tab"
                aria-selected={isActive}
                aria-keyshortcuts="Delete Control+W"
                aria-description={tabs.length > 1 ? 'Delete closes the tab' : undefined}
                tabIndex={isActive ? 0 : -1}
                data-region-focus={isActive ? true : undefined}
                onKeyDown={(e) => {
                let to = -1;
                if (e.key === 'ArrowRight') to = (index + 1) % tabs.length;
                else if (e.key === 'ArrowLeft') to = (index - 1 + tabs.length) % tabs.length;
                else if (e.key === 'Home') to = 0;
                else if (e.key === 'End') to = tabs.length - 1;
                else if (e.key === 'Delete' && tabs.length > 1) {
                  e.preventDefault();
                  closeTab(tab.id);
                  return;
                }
                if (to < 0) return;
                e.preventDefault();
                setActiveTabId(tabs[to].id);
                tabFocusRefs.current[to]?.focus();
              }}
                className="flex-1 min-w-0 h-full flex items-center gap-1.5 rounded-sm"
              >
                <span className={isActive ? 'text-brand-500' : 'text-text-muted'}>{iconOf(tab, accent)}</span>
                <span className="flex-1 truncate text-left leading-none pr-1">{title}</span>
                {prod && <ShieldAlert size={11} className="shrink-0 text-accent-red" aria-label="Production server" />}
              </div>
              {tabs.length > 1 && (
                <button
                  type="button"
                  // For the mouse; the keyboard closes a tab with Delete or
                  // Ctrl+W (a tab list may only hold tabs).
                  tabIndex={-1}
                  aria-hidden
                  aria-label={`Close ${title}`}
                  title="Close tab (Ctrl+W)"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.id);
                  }}
                  className={`shrink-0 w-6 h-6 flex items-center justify-center rounded hover:bg-surface-hover hover:text-accent-red text-text-muted border-none bg-transparent cursor-pointer ${
                    isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                  }`}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <button
        type="button"
        onClick={() => addTab()}
        title="New tab (Ctrl+T)"
        aria-label="New tab"
        className="mb-1 p-1 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer shrink-0"
      >
        <Plus size={14} />
      </button>
      <div className="flex-1 self-stretch" onDoubleClick={() => addTab()} />

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
};
