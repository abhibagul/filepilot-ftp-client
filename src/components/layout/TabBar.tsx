/**
 * The places bar: the tab strip. Places (this computer, servers) come first,
 * as curved tabs with their state on them (connected, dropped, production,
 * transfers); tools (workflows, plugin pages, guides) follow, after a divider,
 * as compact chips that open as a sheet over the files.
 *
 * One click or one key for everything:
 * - a click switches; on a dropped server it also reconnects;
 * - Alt+1…9 go to a place (hold Alt to see the numbers; Ctrl+1 and Ctrl+2
 *   stay the left and right file lists), Ctrl+Tab back to the last tab (keep
 *   Ctrl down and press Tab again to go further back);
 * - hovering a place shows its folder without switching;
 * - files dropped on a place are copied there; holding them over it opens it;
 * - Alt+click shows a place in the other pane of the tab in front.
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Plus,
  X,
  Server,
  Cloud,
  FileCode,
  HelpCircle,
  HardDrive,
  LayoutPanelLeft,
  BookOpen,
  SquareTerminal,
  ShieldAlert,
  ArrowLeft,
  ArrowRight,
  XSquare,
  Workflow,
  ArrowRightToLine,
  Puzzle,
  RotateCcw,
  Folder,
  File as FileIcon,
} from 'lucide-react';
import { useFileSystemStore, type FileSystemTab } from '../../stores/fileSystemStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { useTransferStore } from '../../stores/transferStore';
import { useWorkflowStore } from '../../stores/workflowStore';
import { useToastStore } from '../../stores/toastStore';
import { useRestoreStore, resumePending } from '../../lib/sessionRestore';
import { isProduction, labelColor } from '../../lib/connectionMeta';
import { cycle, isPlace, placeForNumber, touch, transferShare } from '../../lib/places';
import { canDropOnPlace, dropOnPlace } from '../../lib/placesDrop';
import { ContextMenu, type MenuItem } from './sidebar/ContextMenu';
import { tabActions } from './tabMenu';

const GAP = 2;
/** Pointer movement before a press becomes a drag. */
const DRAG_THRESHOLD = 5;
/** Hover this long on a place to peek into it. */
const PEEK_DELAY = 450;
/** Hold dragged files over a place this long to open it. */
const DWELL_DELAY = 800;
/** Hold Alt alone this long to see the places' numbers. */
const HINT_DELAY = 350;

interface Drag {
  index: number;
  startX: number;
  dx: number;
  over: number;
  active: boolean;
  /** Left edge and width of every place when the drag started. */
  rects: { left: number; width: number }[];
}

/** Keys from text fields, editors and terminals are theirs, not ours. */
function typingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || !!el.closest('.monaco-editor, .xterm'));
}

// Order of use, for Ctrl+Tab: kept across renders, the front tab first.
let mru: string[] = [];

export const TabBar: React.FC = () => {
  const { tabs, activeTabId, sheetTabId, setActiveTabId, addTab, closeTab, reorderTabs } = useFileSystemStore();
  const sessions = useConnectionStore((s) => s.sessions);
  const profiles = useConnectionStore((s) => s.profiles);
  const transfers = useTransferStore((s) => s.transfers);
  const pending = useRestoreStore((s) => s.pending);
  const live = useWorkflowStore((s) => s.live);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [hints, setHints] = useState(false);
  const [peek, setPeek] = useState<{ id: string; left: number; top: number } | null>(null);
  const [dropOver, setDropOver] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const placeRefs = useRef<(HTMLDivElement | null)[]>([]);
  const focusRefs = useRef<Record<string, HTMLElement | null>>({});
  const peekTimer = useRef<number | undefined>(undefined);
  const dwellTimer = useRef<number | undefined>(undefined);

  const places = tabs.filter(isPlace);
  const tools = tabs.filter((t) => !isPlace(t));
  /** The tab in front: the sheet's tool, else the active tab. */
  const front = sheetTabId ?? activeTabId;

  const profileOf = (tab: FileSystemTab) => {
    const conn = tab.connectionId ?? tab.leftConnectionId;
    const id = conn ? sessions[conn]?.profileId : null;
    return id ? profiles.find((p) => p.id === id) : undefined;
  };
  const titleOf = (tab: FileSystemTab) => {
    const p = profileOf(tab);
    if (p) return p.name;
    if (isPlace(tab) && !tab.connectionId && !tab.leftConnectionId && !pending[tab.id]) return 'This computer';
    return tab.title;
  };
  /** A server tab whose connection dropped (or did not come back after a restart). */
  const isDown = (tab: FileSystemTab) => isPlace(tab) && (!!pending[tab.id] || (!!tab.connectionId && !sessions[tab.connectionId]));

  // Order of use: the tab in front moves first (not while Ctrl+Tab is cycling).
  const cycling = useRef<{ snapshot: string[]; steps: number } | null>(null);
  useEffect(() => {
    if (!cycling.current) mru = touch(mru, front, tabs.map((t) => t.id));
  }, [front, tabs]);

  // Keep the tab in front visible.
  useLayoutEffect(() => {
    focusRefs.current[front]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [front, tabs.length]);

  const select = (tab: FileSystemTab) => {
    setPeek(null);
    setActiveTabId(tab.id);
    // A dropped server reconnects as it opens.
    if (pending[tab.id]) {
      resumePending(tab.id).catch((e) => useToastStore.getState().addToast(`Could not reconnect: ${e}`, 'error', 8000));
    }
  };

  const closeMany = (ids: string[]) => {
    for (const id of ids) useFileSystemStore.getState().closeTab(id);
  };

  // ── Keyboard ──────────────────────────────────────────────────────────
  useEffect(() => {
    let hintTimer: number | undefined;
    const stopCycle = () => {
      if (!cycling.current) return;
      cycling.current = null;
      const fs = useFileSystemStore.getState();
      mru = touch(mru, fs.sheetTabId ?? fs.activeTabId, fs.tabs.map((t) => t.id));
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt') {
        if (!e.repeat) hintTimer = window.setTimeout(() => setHints(true), HINT_DELAY);
        return;
      }
      // Any other key: Alt was not held for the numbers.
      window.clearTimeout(hintTimer);
      const fs = useFileSystemStore.getState();
      // Alt+1…9: a place (8 is the eighth, 9 the last).
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && /^Digit[1-9]$/.test(e.code)) {
        const target = placeForNumber(fs.tabs.filter(isPlace), Number(e.code.slice(5)));
        if (target) {
          e.preventDefault();
          fs.setActiveTabId(target.id);
        }
        return;
      }
      setHints(false);
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      // Ctrl+Tab: back through the order of use while Ctrl is held.
      if (key === 'tab') {
        e.preventDefault();
        if (!cycling.current) cycling.current = { snapshot: [...mru], steps: 0 };
        cycling.current.steps += e.shiftKey ? -1 : 1;
        const id = cycle(cycling.current.snapshot, cycling.current.steps);
        if (id) fs.setActiveTabId(id);
        return;
      }
      if (typingTarget(e.target)) return;
      const order = [...fs.tabs.filter(isPlace), ...fs.tabs.filter((t) => !isPlace(t))];
      const i = order.findIndex((t) => t.id === (fs.sheetTabId ?? fs.activeTabId));
      if (key === 't' && !e.shiftKey) {
        e.preventDefault();
        fs.addTab();
      } else if (key === 'w' && !e.shiftKey && fs.tabs.length > 1) {
        e.preventDefault();
        // With a sheet open, Ctrl+W closes the tool, not the files under it.
        fs.closeTab(fs.sheetTabId ?? fs.activeTabId);
      } else if (!e.shiftKey && (e.key === 'PageDown' || e.key === 'PageUp')) {
        e.preventDefault();
        const next = order[(i + (e.key === 'PageDown' ? 1 : -1) + order.length) % order.length];
        if (next) fs.setActiveTabId(next.id);
      } else if (e.shiftKey && (e.key === 'PageUp' || e.key === 'PageDown')) {
        e.preventDefault();
        const from = fs.tabs.findIndex((t) => t.id === fs.activeTabId);
        const to = from + (e.key === 'PageUp' ? -1 : 1);
        if (to >= 0 && to < fs.tabs.length) fs.reorderTabs(from, to);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt') {
        window.clearTimeout(hintTimer);
        setHints(false);
      }
      if (e.key === 'Control' || e.key === 'Meta') stopCycle();
    };
    const onBlur = () => {
      window.clearTimeout(hintTimer);
      setHints(false);
      stopCycle();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      window.clearTimeout(hintTimer);
    };
  }, []);

  // ── Dragging places to reorder them ───────────────────────────────────

  const onPointerDown = (e: React.PointerEvent, index: number, tab: FileSystemTab) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    window.clearTimeout(peekTimer.current);
    setPeek(null);
    if (e.altKey) return; // Alt+click: see onClick
    select(tab);
    const rects = placeRefs.current.slice(0, places.length).map((el) => {
      const r = el?.getBoundingClientRect();
      return { left: r?.left ?? 0, width: r?.width ?? 0 };
    });
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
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
    const minDx = first.left - rects[index].left;
    const maxDx = last.left + last.width - (rects[index].left + rects[index].width);
    const dx = Math.max(minDx, Math.min(maxDx, raw));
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
    if (drag?.active && drag.over !== drag.index) {
      // Places move among places: to the store position of the place they land on.
      const from = tabs.findIndex((t) => t.id === places[drag.index].id);
      const to = tabs.findIndex((t) => t.id === places[drag.over].id);
      reorderTabs(from, to);
    }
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

  // ── Alt+click: the place in the other pane of the tab in front ────────
  const showInOtherPane = async (tab: FileSystemTab) => {
    const fs = useFileSystemStore.getState();
    const current = fs.tabs.find((t) => t.id === fs.activeTabId);
    const toast = useToastStore.getState();
    if (!current || !isPlace(current) || current.id === tab.id) return;
    const intoLeft = current.activePane === 'remote';
    const conn = tab.connectionId ?? tab.leftConnectionId;
    if (intoLeft) {
      await fs.setLeftConnectionId(conn);
      await fs.navigateLocal(tab.connectionId ? tab.remotePath : tab.localPath);
    } else if (conn) {
      fs.updateTabConnection(conn, titleOf(tab));
      await fs.navigateRemote(conn, tab.connectionId ? tab.remotePath : tab.localPath);
    } else {
      toast.addToast('This computer can show in the left pane: click the right pane first, then Alt+click again.', 'info', 5000);
      return;
    }
    toast.addToast(`${titleOf(tab)} is now in the ${intoLeft ? 'left' : 'right'} pane`, 'success', 2000);
  };

  // ── Menu ──────────────────────────────────────────────────────────────
  const openMenu = (e: React.MouseEvent, tab: FileSystemTab) => {
    e.preventDefault();
    e.stopPropagation();
    setPeek(null);
    const others = tabs.filter((t) => t.id !== tab.id).map((t) => t.id);
    const group = isPlace(tab) ? places : tools;
    const gi = group.findIndex((t) => t.id === tab.id);
    const right = group.slice(gi + 1).map((t) => t.id);
    const moveTo = (to: number) => {
      if (to < 0 || to >= group.length) return;
      reorderTabs(tabs.findIndex((t) => t.id === tab.id), tabs.findIndex((t) => t.id === group[to].id));
    };
    const own = tabActions(tab, profileOf(tab));
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        // What only this kind of tab can do (duplicate a folder tab, run a workflow, …).
        ...(own.length ? [...own, { kind: 'separator' } as MenuItem] : []),
        { kind: 'item', label: 'Move left', icon: <ArrowLeft size={12} />, disabled: gi === 0, onSelect: () => moveTo(gi - 1) },
        { kind: 'item', label: 'Move right', icon: <ArrowRight size={12} />, disabled: gi === group.length - 1, onSelect: () => moveTo(gi + 1) },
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

  const iconOf = (tab: FileSystemTab, size = 13) => {
    const props = { size, className: 'shrink-0' };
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
      default: {
        const p = profileOf(tab);
        if (p && ['s3', 'gdrive', 'dropbox', 'onedrive', 'azure', 'gcs', 'b2'].includes(String(p.protocol).toLowerCase())) return <Cloud {...props} />;
        return tab.connectionId || tab.leftConnectionId || pending[tab.id] ? <Server {...props} /> : <HardDrive {...props} />;
      }
    }
  };

  // ── Peek ──────────────────────────────────────────────────────────────
  const startPeek = (e: React.PointerEvent, tab: FileSystemTab) => {
    window.clearTimeout(peekTimer.current);
    if (tab.id === activeTabId || drag || e.buttons) return;
    const el = e.currentTarget as HTMLElement;
    peekTimer.current = window.setTimeout(() => {
      const r = el.getBoundingClientRect();
      setPeek({ id: tab.id, left: Math.min(r.left, window.innerWidth - 330), top: r.bottom + 6 });
    }, PEEK_DELAY);
  };
  const endPeek = () => {
    window.clearTimeout(peekTimer.current);
    setPeek(null);
  };

  // ── Files dropped on a place ──────────────────────────────────────────
  const onDragOver = (e: React.DragEvent, tab: FileSystemTab) => {
    if (!canDropOnPlace(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (dropOver !== tab.id) {
      setDropOver(tab.id);
      setPeek(null);
      window.clearTimeout(dwellTimer.current);
      // Held over it: open it instead.
      if (tab.id !== activeTabId) {
        dwellTimer.current = window.setTimeout(() => {
          setDropOver(null);
          select(tab);
        }, DWELL_DELAY);
      }
    }
  };
  const onDragLeave = (e: React.DragEvent) => {
    if ((e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) return;
    window.clearTimeout(dwellTimer.current);
    setDropOver(null);
  };
  const onDrop = (e: React.DragEvent, tab: FileSystemTab) => {
    e.preventDefault();
    window.clearTimeout(dwellTimer.current);
    setDropOver(null);
    void dropOnPlace(tab, e.dataTransfer).catch((err) => useToastStore.getState().addToast(`Drop failed: ${err}`, 'error', 8000));
  };

  const tabKeys = (e: React.KeyboardEvent, tab: FileSystemTab) => {
    const order = [...places, ...tools];
    const i = order.findIndex((t) => t.id === tab.id);
    let to = -1;
    if (e.key === 'ArrowRight') to = (i + 1) % order.length;
    else if (e.key === 'ArrowLeft') to = (i - 1 + order.length) % order.length;
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = order.length - 1;
    else if (e.key === 'Delete' && tabs.length > 1) {
      e.preventDefault();
      closeTab(tab.id);
      return;
    }
    if (to < 0) return;
    e.preventDefault();
    select(order[to]);
    focusRefs.current[order[to].id]?.focus();
  };

  const closeButton = (tab: FileSystemTab, visible: boolean, title: string) =>
    tabs.length > 1 && (
      <button
        type="button"
        // For the mouse; the keyboard closes a tab with Delete or Ctrl+W.
        tabIndex={-1}
        aria-hidden
        aria-label={`Close ${title}`}
        title="Close tab (Ctrl+W)"
        onClick={(e) => {
          e.stopPropagation();
          closeTab(tab.id);
        }}
        className={`shrink-0 w-5 h-5 flex items-center justify-center rounded hover:bg-surface-hover hover:text-accent-red text-text-muted border-none bg-transparent cursor-pointer ${
          visible ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
        }`}
      >
        <X size={11} />
      </button>
    );

  const peekTab = peek ? tabs.find((t) => t.id === peek.id) : undefined;

  return (
    <div
      data-region="Tabs"
      className="relative flex items-end bg-tabbar border-b border-border h-10 select-none w-full shrink-0 px-3 gap-1"
      onDoubleClick={(e) => {
        if (e.target === e.currentTarget || e.target === scrollRef.current) addTab();
      }}
    >
      <div
        ref={scrollRef}
        role="tablist"
        aria-label="Open tabs"
        // Takes the whole row: tabs that size themselves by their own width
        // (to drop their titles when narrow) have no width of their own to give it.
        className="flex-1 flex items-end h-full min-w-0 overflow-x-auto overflow-y-hidden scrollbar-none pl-2"
        style={{ gap: GAP }}
        onWheel={(e) => {
          if (scrollRef.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) scrollRef.current.scrollLeft += e.deltaY;
        }}
      >
        {/* Places */}
        {places.map((tab, index) => {
          const isFront = tab.id === activeTabId;
          const raised = isFront && !sheetTabId;
          const profile = profileOf(tab);
          const prod = isProduction(profile);
          const accent = prod ? '#ef4444' : labelColor(profile);
          const down = isDown(tab);
          const connected = !down && !!(tab.connectionId ?? tab.leftConnectionId);
          const share = transferShare(tab, transfers.values());
          const title = titleOf(tab);
          const next = places[index + 1];
          const divider = !isFront && next && next.id !== activeTabId;
          const dragging = drag?.active && drag.index === index;
          const number = index < 8 ? index + 1 : index === places.length - 1 ? 9 : null;
          const tooltip = [
            title,
            profile ? `${tab.connectionId ? tab.remotePath || '/' : tab.localPath}${prod ? ' (production)' : ''}` : tab.localPath,
            down ? 'Disconnected: click to reconnect' : null,
            number ? `Alt+${number}` : null,
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <div
              key={tab.id}
              ref={(el) => {
                placeRefs.current[index] = el;
              }}
              role="presentation"
              title={peek ? undefined : tooltip}
              onPointerDown={(e) => onPointerDown(e, index, tab)}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={() => setDrag(null)}
              onPointerEnter={(e) => startPeek(e, tab)}
              onPointerLeave={endPeek}
              onClick={(e) => {
                if (e.altKey) void showInOtherPane(tab);
              }}
              onAuxClick={(e) => {
                if (e.button === 1 && tabs.length > 1) {
                  e.preventDefault();
                  closeTab(tab.id);
                }
              }}
              onContextMenu={(e) => openMenu(e, tab)}
              onDragOver={(e) => onDragOver(e, tab)}
              onDragLeave={onDragLeave}
              onDrop={(e) => onDrop(e, tab)}
              style={{
                transform: shiftFor(index) ? `translateX(${shiftFor(index)}px)` : undefined,
                transition: dragging ? 'none' : 'transform 150ms ease',
                zIndex: dragging ? 20 : raised ? 10 : undefined,
              }}
              className={`@container group relative flex items-center h-[33px] shrink basis-[190px] ${isFront ? 'min-w-[140px]' : 'min-w-[46px]'} max-w-[220px] rounded-t-[10px] text-xs cursor-default ${
                raised
                  ? 'bg-surface-1 text-text-primary font-semibold'
                  : isFront
                    ? 'bg-surface-1/60 text-text-primary font-semibold'
                    : 'text-text-secondary hover:bg-surface-1/45 hover:text-text-primary'
              } ${dropOver === tab.id ? '!bg-brand-500/15 outline outline-2 outline-dashed outline-brand-500 -outline-offset-2' : ''} ${
                dragging ? 'shadow-lg ring-1 ring-brand-500/40 !bg-surface-1' : ''
              }`}
            >
              {/* The front tab's curved feet, flowing into the pane */}
              {raised && (
                <>
                  <span aria-hidden className="absolute bottom-0 -left-[10px] w-[10px] h-[10px] [background:radial-gradient(circle_at_0_0,transparent_9.5px,var(--color-surface-1)_10px)]" />
                  <span aria-hidden className="absolute bottom-0 -right-[10px] w-[10px] h-[10px] [background:radial-gradient(circle_at_100%_0,transparent_9.5px,var(--color-surface-1)_10px)]" />
                </>
              )}
              {accent && <span aria-hidden className="absolute left-3 right-3 top-0 h-[2px] rounded-b" style={{ background: accent }} />}
              {divider && <span aria-hidden className="absolute -right-[2px] top-[9px] bottom-[9px] w-px bg-border-hover group-hover:opacity-0" />}
              {hints && number && (
                <span aria-hidden className="absolute -top-0.5 left-1 z-10 min-w-[16px] h-4 px-1 rounded bg-text-primary text-surface-0 text-[10px] font-bold flex items-center justify-center shadow">
                  {number}
                </span>
              )}
              <div
                ref={(el) => {
                  focusRefs.current[tab.id] = el;
                }}
                role="tab"
                aria-selected={isFront}
                aria-keyshortcuts={number ? `Alt+${number} Delete Control+W` : 'Delete Control+W'}
                aria-description={[down ? 'Disconnected' : connected ? 'Connected' : null, share ? `Transferring, ${share.percent}%` : null, prod ? 'Production' : null]
                  .filter(Boolean)
                  .join(', ') || undefined}
                tabIndex={isFront ? 0 : -1}
                data-region-focus={isFront ? true : undefined}
                onKeyDown={(e) => tabKeys(e, tab)}
                className="flex-1 min-w-0 h-full flex items-center gap-1.5 pl-3 pr-1 rounded-sm"
              >
                <span className={`relative inline-flex ${prod ? 'text-accent-red' : isFront ? 'text-brand-500' : 'text-text-muted'} ${down ? 'opacity-60' : ''}`}>
                  {iconOf(tab)}
                  {(connected || down) && (
                    <span
                      aria-hidden
                      className={`absolute -right-[3px] -bottom-[2px] w-[7px] h-[7px] rounded-full ring-2 ${raised ? 'ring-surface-1' : 'ring-tabbar'} ${down ? 'bg-text-muted' : 'bg-brand-500'}`}
                    />
                  )}
                </span>
                <span className={`flex-1 truncate text-left leading-none @max-[78px]:hidden ${down ? 'text-text-muted' : ''}`}>{title}</span>
                {prod && <ShieldAlert size={11} className="shrink-0 text-accent-red @max-[110px]:hidden" aria-label="Production server" />}
                {down && <RotateCcw size={11} className="shrink-0 text-text-muted @max-[110px]:hidden" aria-label="Disconnected: click to reconnect" />}
              </div>
              {closeButton(tab, raised, title)}
              {share && (
                <span aria-hidden className="absolute left-3 right-3 bottom-[3px] h-[2px] rounded-full bg-border overflow-hidden">
                  <span className="block h-full bg-brand-500 transition-[width] duration-300" style={{ width: `${Math.max(4, share.percent)}%` }} />
                </span>
              )}
            </div>
          );
        })}

        {/* Tools: compact chips after a divider; they open as a sheet over the files */}
        {tools.length > 0 && <span aria-hidden className="self-center shrink-0 w-px h-5 bg-border-hover mx-2" />}
        {tools.map((tab) => {
          const isFront = tab.id === front;
          const running = tab.type === 'workflow-editor' && !!tab.workflowId && !!live[tab.workflowId];
          return (
            <div
              key={tab.id}
              role="presentation"
              title={`${tab.title}${running ? ' · running' : ''}`}
              onPointerDown={(e) => {
                if (e.button === 0 && !(e.target as HTMLElement).closest('button')) select(tab);
              }}
              onAuxClick={(e) => {
                if (e.button === 1 && tabs.length > 1) {
                  e.preventDefault();
                  closeTab(tab.id);
                }
              }}
              onContextMenu={(e) => openMenu(e, tab)}
              className={`@container group self-center shrink basis-[160px] min-w-[34px] max-w-[180px] h-7 mb-[3px] flex items-center rounded-full text-[11.5px] cursor-default border ${
                isFront
                  ? 'bg-surface-1 border-brand-500/60 text-text-primary font-semibold'
                  : 'bg-surface-2/70 border-transparent text-text-secondary hover:text-text-primary hover:bg-surface-2'
              }`}
            >
              <div
                ref={(el) => {
                  focusRefs.current[tab.id] = el;
                }}
                role="tab"
                aria-selected={isFront}
                tabIndex={isFront ? 0 : -1}
                onKeyDown={(e) => tabKeys(e, tab)}
                className="flex-1 min-w-0 h-full flex items-center gap-1.5 pl-2.5 pr-0.5"
              >
                <span className={`relative inline-flex ${isFront ? 'text-brand-500' : 'text-text-muted'}`}>
                  {iconOf(tab, 12)}
                  {running && <span aria-hidden className="absolute -right-[3px] -bottom-[2px] w-[7px] h-[7px] rounded-full bg-violet-400 ring-2 ring-tabbar animate-pulse" />}
                </span>
                <span className="flex-1 truncate leading-none @max-[70px]:hidden">{tab.title}</span>
              </div>
              {closeButton(tab, false, tab.title)}
            </div>
          );
        })}
        <button
          type="button"
          onClick={() => addTab()}
          title="New tab (Ctrl+T)"
          aria-label="New tab"
          className="self-center ml-1 p-1 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer shrink-0"
        >
          <Plus size={14} />
        </button>
      </div>

      {/* Peek: the folder of a place, without switching to it */}
      {peek && peekTab && <PlacePeek tab={peekTab} title={titleOf(peekTab)} left={peek.left} top={peek.top} down={isDown(peekTab)} share={transferShare(peekTab, transfers.values())} />}

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
};

/** What a place shows when hovered: its folder and state. Peeking only: the tab in front stays. */
function PlacePeek({
  tab,
  title,
  left,
  top,
  down,
  share,
}: {
  tab: FileSystemTab;
  title: string;
  left: number;
  top: number;
  down: boolean;
  share: { percent: number; count: number } | null;
}) {
  const remote = !!tab.connectionId;
  const path = remote ? tab.remotePath : tab.localPath;
  const entries = (remote ? tab.remoteEntries : tab.localEntries).filter((e) => e.path !== 'PARENT_DIR');
  const shown = [...entries].sort((a, b) => Number(b.entry_type === 'directory') - Number(a.entry_type === 'directory')).slice(0, 7);
  return (
    <div
      role="tooltip"
      className="fixed z-[80] w-[320px] rounded-xl border border-border-hover bg-surface-1 shadow-[0_18px_50px_rgba(0,0,0,0.45)] overflow-hidden text-xs pointer-events-none animate-fade-in"
      style={{ left, top }}
    >
      <div className="px-3.5 pt-3 pb-2">
        <div className="flex items-center gap-2">
          <span className={`w-2 h-2 rounded-full ${down ? 'bg-text-muted' : remote || tab.leftConnectionId ? 'bg-brand-500' : 'bg-transparent'}`} />
          <span className="font-semibold text-text-primary truncate">{title}</span>
          <span className="ml-auto shrink-0 text-[11px] text-text-muted">{down ? 'Disconnected' : share ? `${share.count} transfer${share.count === 1 ? '' : 's'} · ${share.percent}%` : remote ? 'Connected' : 'This computer'}</span>
        </div>
        <div className="mt-0.5 font-mono text-[11px] text-text-secondary truncate">{path || '/'}</div>
      </div>
      <div className="border-t border-border py-1">
        {shown.length === 0 ? (
          <p className="m-0 px-3.5 py-2 text-[11px] text-text-muted">{down ? 'Click the tab to reconnect.' : 'Not listed yet: open it once to see its files here.'}</p>
        ) : (
          shown.map((e) => (
            <div key={e.path} className="h-6 flex items-center gap-2 px-3.5 text-[11.5px] text-text-primary">
              {e.entry_type === 'directory' ? <Folder size={12} className="text-brand-500 shrink-0" /> : <FileIcon size={12} className="text-text-muted shrink-0" />}
              <span className="truncate">{e.name}</span>
            </div>
          ))
        )}
        {entries.length > shown.length && <div className="px-3.5 pt-0.5 pb-1 text-[11px] text-text-muted">and {entries.length - shown.length} more</div>}
      </div>
      <div className="px-3.5 py-1.5 border-t border-border text-[10.5px] text-text-muted">Click to switch · drop files here to copy them · Alt+click: other pane</div>
    </div>
  );
}

