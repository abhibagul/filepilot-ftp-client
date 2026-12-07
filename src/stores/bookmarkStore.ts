import { create } from 'zustand';
import { saveDurable } from '../lib/durableStorage';

export interface PinnedItem {
  id: string;
  name: string;
  path: string;
  isLocal: boolean;
  connectionId: string | null;
  host: string | null;
}

interface BookmarkState {
  pinnedItems: PinnedItem[];
  pinItem: (name: string, path: string, isLocal: boolean, connectionId: string | null, host: string | null) => void;
  unpinItem: (id: string) => void;
  isPinned: (path: string, isLocal: boolean, connectionId: string | null) => boolean;
}

export const useBookmarkStore = create<BookmarkState>((set, get) => {
  // Load initially from LocalStorage
  let initialPins: PinnedItem[] = [];
  try {
    const raw = localStorage.getItem('filepilot_pinned_items');
    if (raw) {
      initialPins = JSON.parse(raw);
    }
  } catch (e) {
    console.error('Failed to parse pinned items from localStorage:', e);
  }

  return {
    pinnedItems: initialPins,

    pinItem: (name, path, isLocal, connectionId, host) => {
      const { pinnedItems } = get();
      // Check duplicate
      const exists = pinnedItems.some(
        (p) => p.path === path && p.isLocal === isLocal && p.connectionId === connectionId
      );
      if (exists) return;

      const newItem: PinnedItem = {
        id: `${isLocal ? 'local' : 'remote'}_${Date.now()}`,
        name: name || path.split('/').pop() || path,
        path,
        isLocal,
        connectionId,
        host,
      };

      const updated = [...pinnedItems, newItem];
      set({ pinnedItems: updated });
      saveDurable('filepilot_pinned_items', JSON.stringify(updated));
    },

    unpinItem: (id) => {
      const { pinnedItems } = get();
      const updated = pinnedItems.filter((p) => p.id !== id);
      set({ pinnedItems: updated });
      saveDurable('filepilot_pinned_items', JSON.stringify(updated));
    },

    isPinned: (path, isLocal, connectionIdOrHost) => {
      const { pinnedItems } = get();
      return pinnedItems.some(
        (p) => p.path === path && p.isLocal === isLocal && (p.connectionId === connectionIdOrHost || p.host === connectionIdOrHost)
      );
    },
  };
});
