import React, { useState, useEffect } from 'react';
import { Plus, X, Folder, Server, Copy, FileCode, HelpCircle } from 'lucide-react';
import { useFileSystemStore } from '../../stores/fileSystemStore';

export const TabBar: React.FC = () => {
  const { tabs, activeTabId, setActiveTabId, addTab, duplicateTab, closeTab, reorderTabs } = useFileSystemStore();
  const [contextMenuTabId, setContextMenuTabId] = useState<string | null>(null);
  const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number } | null>(null);
  
  const [draggedTabIndex, setDraggedTabIndex] = useState<number | null>(null);

  const handleTabContextMenu = (e: React.MouseEvent, tabId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenuTabId(tabId);
    setContextMenuPos({ x: e.clientX, y: e.clientY });
  };

  useEffect(() => {
    const closeMenu = () => {
      setContextMenuTabId(null);
      setContextMenuPos(null);
    };
    window.addEventListener('click', closeMenu);
    window.addEventListener('contextmenu', closeMenu);
    return () => {
      window.removeEventListener('click', closeMenu);
      window.removeEventListener('contextmenu', closeMenu);
    };
  }, []);

  return (
    <div className="flex items-center bg-surface-2 border-b border-border/60 h-10 select-none w-full overflow-hidden shrink-0 pt-1 px-4 relative">
      {/* Scrollable Tabs Container */}
      <div className="flex-1 flex items-end h-full overflow-x-auto scrollbar-none gap-1.5">
        {tabs.map((tab, index) => {
          const isActive = tab.id === activeTabId;
          const isRemote = tab.connectionId !== null;
          const isDragged = draggedTabIndex === index;

          const activeColorClass = tab.type === 'macro-editor' || tab.type === 'macro-docs'
            ? 'border-t-[#00b857] text-[#00b857]'
            : isRemote
              ? 'border-t-brand-500 text-brand-600'
              : 'border-t-accent-cyan text-accent-cyan';

          return (
            <div
              key={tab.id}
              onClick={() => setActiveTabId(tab.id)}
              onContextMenu={(e) => handleTabContextMenu(e, tab.id)}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                // Set a transparent drag image to hide the default browser drag ghost
                const img = new Image();
                img.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
                e.dataTransfer.setDragImage(img, 0, 0);
                setDraggedTabIndex(index);
              }}
              onDragOver={(e) => {
                e.preventDefault();
              }}
              onDragEnter={(e) => {
                e.preventDefault();
                if (draggedTabIndex !== null && draggedTabIndex !== index) {
                  reorderTabs(draggedTabIndex, index);
                  setDraggedTabIndex(index);
                }
              }}
              onDragEnd={() => {
                setDraggedTabIndex(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setDraggedTabIndex(null);
              }}
              className={`group flex items-center gap-2 h-8 px-4 rounded-t-lg text-xs transition-all duration-150 cursor-grab active:cursor-grabbing select-none min-w-[130px] max-w-[210px] relative border-t border-x ${
                isDragged
                  ? 'bg-surface-0 border-[#00b857] text-[#00b857] scale-[1.02] shadow-md z-20 opacity-80'
                  : isActive
                    ? `bg-surface-0 border-t-2 ${activeColorClass} border-x border-border/60 font-extrabold shadow-md z-10`
                    : 'bg-surface-3/55 hover:bg-surface-hover/80 text-text-secondary hover:text-text-primary border-x border-x-transparent border-t-2 border-t-transparent'
              }`}
            >
              {/* Tab Icon */}
              <div className="shrink-0">
                {tab.type === 'macro-editor' ? (
                  <FileCode size={11} className={isActive ? 'text-[#00b857] font-bold' : 'text-text-muted'} />
                ) : tab.type === 'macro-docs' ? (
                  <HelpCircle size={11} className={isActive ? 'text-[#00b857] font-bold' : 'text-text-muted'} />
                ) : isRemote ? (
                  <Server size={11} className={isActive ? 'text-brand-600 font-bold' : 'text-text-muted'} />
                ) : (
                  <Folder size={11} className={isActive ? 'text-accent-cyan font-bold' : 'text-text-muted'} />
                )}
              </div>

              {/* Tab Title */}
              <span className="flex-1 truncate pr-1 text-left leading-none font-semibold">
                {tab.title}
              </span>

              {/* Close Button */}
              {tabs.length > 1 && (
                <button aria-label={`Close tab ${tab.title}`} title="Close tab"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.id);
                  }}
                  className="p-0.5 rounded-full hover:bg-surface-hover hover:text-accent-red text-text-muted transition-all cursor-pointer flex items-center justify-center border-none bg-transparent"
                >
                  <X size={10} />
                </button>
              )}
            </div>
          );
        })}
        {/* New Tab Button (Chrome style) */}
        <button
          onClick={() => addTab()}
          title="Open new session tab"
          className="p-1 mb-1.5 rounded-full bg-surface-3 hover:bg-surface-hover text-text-secondary hover:text-text-primary transition-all cursor-pointer flex items-center justify-center shrink-0 self-center ml-2.5 border border-border/60 shadow-sm"
        >
          <Plus size={11} />
        </button>
      </div>

      {/* Tab Context Menu */}
      {contextMenuTabId && contextMenuPos && (
        <div
          style={{
            position: 'fixed',
            left: contextMenuPos.x,
            top: contextMenuPos.y,
          }}
          className="z-[999] min-w-[170px] bg-surface-1 border border-border rounded-lg shadow-xl py-1 text-xs text-text-primary animate-fade-in flex flex-col"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              duplicateTab(contextMenuTabId);
              setContextMenuTabId(null);
              setContextMenuPos(null);
            }}
            className="flex items-center gap-2 w-full px-3 py-2 text-left hover:bg-surface-hover hover:text-[#00b857] transition-colors border-none bg-transparent cursor-pointer font-semibold text-text-primary"
          >
            <Copy size={12} />
            <span>Duplicate Session</span>
          </button>
          {tabs.length > 1 && (
            <button
              type="button"
              onClick={() => {
                closeTab(contextMenuTabId);
                setContextMenuTabId(null);
                setContextMenuPos(null);
              }}
              className="flex items-center gap-2 w-full px-3 py-2 text-left hover:bg-surface-hover hover:text-red-600 transition-colors border-none bg-transparent cursor-pointer font-semibold text-text-primary border-t border-border"
            >
              <X size={12} className="text-red-500" />
              <span>Close Tab</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};
