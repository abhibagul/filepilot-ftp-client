/**
 * A section of a plugin's details tab asked for from elsewhere (the install dialog's "Set it up" opens
 * Settings): the tab shows it when it opens, or at once when it is open.
 */
import { create } from 'zustand';

export type DetailsSection = 'overview' | 'features' | 'permissions' | 'settings' | 'activity' | 'inspector' | 'changes' | 'details';

export const usePluginDetailsSection = create<{ wanted: Record<string, DetailsSection | undefined>; ask: (pluginId: string, section: DetailsSection) => void; done: (pluginId: string) => void }>(
  (set) => ({
    wanted: {},
    ask: (pluginId, section) => set((s) => ({ wanted: { ...s.wanted, [pluginId]: section } })),
    done: (pluginId) => set((s) => ({ wanted: { ...s.wanted, [pluginId]: undefined } })),
  }),
);
