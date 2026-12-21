/**
 * The places bar: the tab strip. Every tab (this computer, servers, workflows,
 * plugin pages, guides) is a curved tab, in the order they were opened or
 * dragged to; servers show their state on them (connected, dropped,
 * production, transfers), workflows show when they run.
 *
 * One click or one key for everything:
 * - a click switches; on a dropped server it also reconnects;
 * - Alt+1…9 go to a tab (hold Alt to see the numbers; Ctrl+1 and Ctrl+2
 *   stay the left and right file lists), Ctrl+Tab back to the last tab (keep
 *   Ctrl down and press Tab again to go further back);
 * - hovering a tab shows a card: for a place, its server, state and folders
 *   (and the files of one behind); for a tool, what it is and how it is doing;
 * - files dropped on a server or this computer are copied there; holding
 *   them over it opens it;
 * - Alt+click shows a place in the other pane of the tab in front.
 */
import { useShallow } from 'zustand/react/shallow';
import { dialogOpen } from '../../lib/shortcuts';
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
  RotateCcw,
} from 'lucide-react';
import { useFileSystemStore, type FileSystemTab } from '../../stores/fileSystemStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { useTransferStore } from '../../stores/transferStore';
import { useWorkflowStore } from '../../stores/workflowStore';
import { useToastStore } from '../../stores/toastStore';
import { useRestoreStore, resumePending } from '../../lib/sessionRestore';
import { isProduction, labelColor } from '../../lib/connectionMeta';
import { cycle, isPlace, placeForNumber, placeTransfers, touch, transferShare } from '../../lib/places';
import { canDropOnPlace, dropOnPlace } from '../../lib/placesDrop';
import { ContextMenu, type MenuItem } from './sidebar/ContextMenu';
import { tabActions } from './tabMenu';
import { CARD_WIDTH, PlaceCard, ToolCard } from './TabCard';
import { TabPluginIcon } from '../plugins/PluginActions';

const GAP = 2;
/** Pointer movement before a press becomes a drag. */
const DRAG_THRESHOLD = 5;
/** Hover this long on a tab to see its card. */
const PEEK_DELAY = 450;
/** A card closed this recently: the next tab's card shows at once. */
const WARM_FOR = 500;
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
  if (!el || typeof el.closest !== 'function') return false;
  return (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || !!el.closest('.monaco-editor, .xterm'));
}

/**
 * The front tab's colour: the colour right under it at the top of its page, so
 * it runs on into it (the file panes' headers, a plugin's page and guide, the
 * workflow editor's header). `apart`: its page is not that colour (a plugin's
 * panel draws on white), so the tab sits on the strip's line instead.
 */
export function pageColor(tab: FileSystemTab): { bg: string; apart?: boolean } {
  switch (tab.type ?? 'file-browser') {
    case 'file-browser':
    case 'plugin-details':
    case 'plugin-docs':
      return { bg: 'var(--color-surface-2)' };
    case 'plugin-panel':
      return { bg: 'var(--color-surface-2)', apart: true };
    case 'workflow-editor':
    case 'macro-editor':
      return { bg: 'var(--color-surface-1)' };
    default:
      return { bg: 'var(--color-surface-0)' };
  }
}

// Order of use, for Ctrl+Tab: kept across renders, the front tab first.
let mru: string[] = [];

export const TabBar: React.FC = () => {
  const { tabs, activeTabId, setActiveTabId, addTab, closeTab, reorderTabs } = useFileSystemStore(useShallow((s) => ({ tabs: s.tabs, activeTabId: s.activeTabId, setActiveTabId: s.setActiveTabId, addTab: s.addTab, closeTab: s.closeTab, reorderTabs: s.reorderTabs })));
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
  const tabRefs = useRef<(HTMLDivElement | null)[]>([]);
  const focusRefs = useRef<Record<string, HTMLElement | null>>({});
  const peekTimer = useRef<number | undefined>(undefined);
  const peekClosedAt = useRef(0);
  const dwellTimer = useRef<number | undefined>(undefined);

  const front = activeTabId;

  const profileOf = (tab: FileSystemTab) => {
    const conn = tab.connectionId ?? tab.leftConnectionId;
    // A dropped server still has its profile, waiting to reconnect.
    const id = (conn ? sessions[conn]?.profileId : null) ?? pending[tab.id]?.profileId;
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
      mru = touch(mru, fs.activeTabId, fs.tabs.map((t) => t.id));
    };
    const onKeyDown = (e: KeyboardEvent) => {
      // Tabs stay put behind an open dialog.
      if (dialogOpen()) return;
      if (e.key === 'Alt') {
        if (!e.repeat) hintTimer = window.setTimeout(() => setHints(true), HINT_DELAY);
        return;
      }
      // Any other key: Alt was not held for the numbers.
      window.clearTimeout(hintTimer);
      const fs = useFileSystemStore.getState();
      // Alt+1…9: a tab (8 is the eighth, 9 the last).
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && /^Digit[1-9]$/.test(e.code)) {
        const target = placeForNumber(fs.tabs, Number(e.code.slice(5)));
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
      const order = fs.tabs;
      const i = order.findIndex((t) => t.id === fs.activeTabId);
      if (key === 't' && !e.shiftKey) {
        e.preventDefault();
        fs.addTab();
      } else if (key === 'w' && !e.shiftKey && fs.tabs.length > 1) {
        e.preventDefault();
        fs.closeTab(fs.activeTabId);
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

  // ── Dragging tabs to reorder them ─────────────────────────────────────

  const onPointerDown = (e: React.PointerEvent, index: number, tab: FileSystemTab) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    window.clearTimeout(peekTimer.current);
    setPeek(null);
    if (e.altKey) return; // Alt+click: see onClick
    select(tab);
    const rects = tabRefs.current.slice(0, tabs.length).map((el) => {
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
    if (drag?.active && drag.over !== drag.index) reorderTabs(drag.index, drag.over);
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
    const group = tabs;
    const gi = group.findIndex((t) => t.id === tab.id);
    const right = group.slice(gi + 1).map((t) => t.id);
    const moveTo = (to: number) => {
      if (to >= 0 && to < group.length) reorderTabs(gi, to);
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

  const iconOf = (tab: FileSystemTab, size = 13, card = false) => {
    const props = { size, className: 'shrink-0' };
    switch (tab.type) {
      case 'macro-editor':
        return <FileCode {...props} />;
      case 'macro-docs':
        return <HelpCircle {...props} />;
      // A plugin's own picture (larger on its hover card, where it has room).
      case 'plugin-panel':
        return <TabPluginIcon pluginId={tab.pluginId} size={size} pictureSize={card ? 26 : size + 1} fallback={LayoutPanelLeft} />;
      case 'plugin-details':
        return <TabPluginIcon pluginId={tab.pluginId} size={size} pictureSize={card ? 26 : size + 1} />;
      case 'plugin-docs':
        return <BookOpen {...props} />;
      case 'ssh-macro-editor':
        return <SquareTerminal {...props} />;
      case 'workflow-editor':
        return <Workflow {...props} />;
      default: {
        const p = profileOf(tab);
        if (p && ['s3', 'oss', 'cos', 'obs', 'gcs', 'azureblob', 'googledrive', 'dropbox', 'onedrive', 'gdrive', 'azure', 'b2'].includes(String(p.protocol).toLowerCase())) return <Cloud {...props} />;
        return tab.connectionId || tab.leftConnectionId || pending[tab.id] ? <Server {...props} /> : <HardDrive {...props} />;
      }
    }
  };

  // ── Peek ──────────────────────────────────────────────────────────────
  const startPeek = (e: React.PointerEvent, tab: FileSystemTab) => {
    window.clearTimeout(peekTimer.current);
    if (drag || e.buttons || menu) return;
    const el = e.currentTarget as HTMLElement;
    const show = () => {
      const r = el.getBoundingClientRect();
      setPeek({ id: tab.id, left: Math.max(8, Math.min(r.left, window.innerWidth - CARD_WIDTH - 8)), top: r.bottom + 6 });
    };
    // Moving along the tabs with a card open: the next card shows at once.
    if (Date.now() - peekClosedAt.current < WARM_FOR) show();
    else peekTimer.current = window.setTimeout(show, PEEK_DELAY);
  };
  const endPeek = () => {
    window.clearTimeout(peekTimer.current);
    if (peek) peekClosedAt.current = Date.now();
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
    const order = tabs;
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
  /** A tab's Alt+number: 1…8, and 9 for the last. */
  const numberOf = (index: number) => (index < 8 ? index + 1 : index === tabs.length - 1 ? 9 : null);

  const placeCard = (tab: FileSystemTab, at: { left: number; top: number }) => {
    const profile = profileOf(tab);
    const index = tabs.findIndex((t) => t.id === tab.id);
    return (
      <PlaceCard
        tab={tab}
        title={titleOf(tab)}
        icon={iconOf(tab, 17)}
        profile={profile}
        production={isProduction(profile)}
        accent={labelColor(profile)}
        front={tab.id === activeTabId}
        down={isDown(tab)}
        share={transferShare(tab, transfers.values())}
        transfers={placeTransfers(tab, transfers.values())}
        number={numberOf(index)}
        left={at.left}
        top={at.top}
      />
    );
  };
  const toolCard = (tab: FileSystemTab, at: { left: number; top: number }) => (
    <ToolCard
      tab={tab}
      icon={iconOf(tab, 17, true)}
      front={tab.id === front}
      running={tab.type === 'workflow-editor' && !!tab.workflowId && !!live[tab.workflowId]}
      left={at.left}
      top={at.top}
    />
  );

  return (
    <div
      data-region="Tabs"
      className="relative flex items-end bg-tabbar h-10 select-none w-full shrink-0 px-3 gap-1"
      onDoubleClick={(e) => {
        if (e.target === e.currentTarget || e.target === scrollRef.current) addTab();
      }}
    >
      {/* The strip's bottom line, under the tabs: the front tab covers it, running on into the pane below */}
      <span aria-hidden className="absolute inset-x-0 bottom-0 h-px bg-border" />
      <div
        ref={scrollRef}
        role="tablist"
        aria-label="Open tabs"
        // Takes the whole row: tabs that size themselves by their own width
        // (to drop their titles when narrow) have no width of their own to give it.
        className="relative flex-1 flex items-end h-full min-w-0 overflow-x-auto overflow-y-hidden scrollbar-none pl-2"
        style={{ gap: GAP }}
        onWheel={(e) => {
          if (scrollRef.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) scrollRef.current.scrollLeft += e.deltaY;
        }}
      >
        {tabs.map((tab, index) => {
          const place = isPlace(tab);
          const isFront = tab.id === activeTabId;
          const profile = place ? profileOf(tab) : undefined;
          const prod = isProduction(profile);
          // A colour label shows on the icon (production has its own red and shield).
          const label = prod ? undefined : labelColor(profile);
          const down = isDown(tab);
          const connected = place && !down && !!(tab.connectionId ?? tab.leftConnectionId);
          const running = tab.type === 'workflow-editor' && !!tab.workflowId && !!live[tab.workflowId];
          const share = place ? transferShare(tab, transfers.values()) : null;
          const title = titleOf(tab);
          const next = tabs[index + 1];
          const divider = !isFront && next && next.id !== activeTabId;
          const dragging = drag?.active && drag.index === index;
          const number = numberOf(index);
          const page = pageColor(tab);
          return (
            <div
              key={tab.id}
              data-exit="collapse-x"
              ref={(el) => {
                tabRefs.current[index] = el;
              }}
              role="presentation"
              onPointerDown={(e) => onPointerDown(e, index, tab)}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={() => setDrag(null)}
              onPointerEnter={(e) => startPeek(e, tab)}
              onPointerLeave={endPeek}
              onClick={(e) => {
                if (e.altKey && place) void showInOtherPane(tab);
              }}
              onAuxClick={(e) => {
                if (e.button === 1 && tabs.length > 1) {
                  e.preventDefault();
                  closeTab(tab.id);
                }
              }}
              onContextMenu={(e) => openMenu(e, tab)}
              // Files can be dropped on places, not on tools.
              onDragOver={place ? (e) => onDragOver(e, tab) : undefined}
              onDragLeave={place ? onDragLeave : undefined}
              onDrop={place ? (e) => onDrop(e, tab) : undefined}
              style={{
                transform: shiftFor(index) ? `translateX(${shiftFor(index)}px)` : undefined,
                transition: dragging ? 'none' : 'transform 150ms ease',
                zIndex: dragging ? 20 : isFront ? 10 : undefined,
                ...(isFront && !dragging ? ({ '--tab-bg': page.bg, background: page.bg } as React.CSSProperties) : {}),
              }}
              className={`fp-tab @container group relative flex items-center h-[33px] shrink basis-[190px] ${isFront ? 'min-w-[140px]' : 'min-w-[46px]'} max-w-[220px] rounded-t-[10px] text-xs cursor-default ${
                isFront
                  ? `font-semibold text-text-primary ${page.apart ? 'border border-border' : ''}`
                  : 'text-text-secondary hover:bg-surface-1/45 hover:text-text-primary'
              } ${dropOver === tab.id ? '!bg-brand-500/15 outline outline-2 outline-dashed outline-brand-500 -outline-offset-2' : ''} ${
                dragging ? 'shadow-lg ring-1 ring-brand-500/40 !bg-surface-1' : ''
              }`}
            >
              {/* The front tab's outline and curved feet: its sides stop where the feet begin, and the
                  outline curves with the feet into the strip's line, flowing into the page. The outline
                  keeps it clear when its page is as dark as the strip. */}
              {isFront && !dragging && !page.apart && (
                <>
                  <span aria-hidden className="pointer-events-none absolute inset-x-0 top-0 bottom-[11px] rounded-t-[10px] border border-b-0 border-border" />
                  <span
                    aria-hidden
                    className="pointer-events-none absolute bottom-0 -left-[10px] w-[11px] h-[11px]"
                    style={{ background: 'radial-gradient(circle at 0 0, transparent 10px, var(--color-border) 10px, var(--color-border) 11px, var(--tab-bg) 11px)' }}
                  />
                  <span
                    aria-hidden
                    className="pointer-events-none absolute bottom-0 -right-[10px] w-[11px] h-[11px]"
                    style={{ background: 'radial-gradient(circle at 100% 0, transparent 10px, var(--color-border) 10px, var(--color-border) 11px, var(--tab-bg) 11px)' }}
                  />
                </>
              )}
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
                aria-description={[
                  down ? 'Disconnected' : connected ? 'Connected' : null,
                  share ? `Transferring, ${share.percent}%` : null,
                  prod ? 'Production' : null,
                  running ? 'Running' : null,
                ]
                  .filter(Boolean)
                  .join(', ') || undefined}
                tabIndex={isFront ? 0 : -1}
                data-region-focus={isFront ? true : undefined}
                onKeyDown={(e) => tabKeys(e, tab)}
                className="flex-1 min-w-0 h-full flex items-center gap-1.5 pl-3 pr-1 rounded-sm"
              >
                <span
                  className={`relative inline-flex ${prod ? 'text-accent-red' : label ? '' : isFront ? 'text-brand-500' : 'text-text-muted'} ${down ? 'opacity-60' : ''}`}
                  style={label ? { color: label } : undefined}
                >
                  {iconOf(tab)}
                  {(connected || down || running) && (
                    <span
                      aria-hidden
                      className={`absolute -right-[3px] -bottom-[2px] w-[7px] h-[7px] rounded-full ring-2 ${isFront ? 'ring-[var(--tab-bg)]' : 'ring-tabbar'} ${
                        running ? 'bg-violet-400 animate-pulse' : down ? 'bg-text-muted' : 'bg-brand-500'
                      }`}
                    />
                  )}
                </span>
                <span className={`flex-1 truncate text-left leading-none @max-[78px]:hidden ${down ? 'text-text-muted' : ''}`}>{title}</span>
                {prod && <ShieldAlert size={11} className="shrink-0 text-accent-red @max-[110px]:hidden" aria-label="Production server" />}
                {down && <RotateCcw size={11} className="shrink-0 text-text-muted @max-[110px]:hidden" aria-label="Disconnected: click to reconnect" />}
              </div>
              {closeButton(tab, isFront, title)}
              {share && (
                <span aria-hidden className="absolute left-3 right-3 bottom-[3px] h-[2px] rounded-full bg-border overflow-hidden">
                  <span className="block h-full bg-brand-500 transition-[width] duration-300" style={{ width: `${Math.max(4, share.percent)}%` }} />
                </span>
              )}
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

      {/* The hovered tab's card */}
      {peek && peekTab && (isPlace(peekTab) ? placeCard(peekTab, peek) : toolCard(peekTab, peek))}

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
};
