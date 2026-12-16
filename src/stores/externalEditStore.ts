import { create } from 'zustand';
import { listen } from '@tauri-apps/api/event';
import * as api from '../lib/tauri-api';
import { useToastStore } from './toastStore';
import { notifyDesktop } from '../lib/notifications';

export interface EditEntry extends api.ExternalEdit {
  status: 'watching' | 'uploading' | 'uploaded' | 'error';
  message?: string;
  lastUpload?: number;
}

interface EditEvent {
  id: string;
  name: string;
  remote_path: string;
  status: 'watching' | 'uploading' | 'uploaded' | 'error' | 'stopped';
  message?: string | null;
}

interface ExternalEditState {
  edits: Record<string, EditEntry>;
  open: (connectionId: string, remotePath: string) => Promise<void>;
  stop: (id: string) => Promise<void>;
}

/** Files open in an external editor; their saves are uploaded. */
export const useExternalEditStore = create<ExternalEditState>((set) => {
  listen<EditEvent>('external-edit', (e) => {
    const ev = e.payload;
    set((s) => {
      const prev = s.edits[ev.id];
      if (ev.status === 'stopped') {
        const { [ev.id]: _gone, ...rest } = s.edits;
        return { edits: rest };
      }
      if (!prev) return {};
      return {
        edits: {
          ...s.edits,
          [ev.id]: { ...prev, status: ev.status, message: ev.message ?? undefined, lastUpload: ev.status === 'uploaded' ? Date.now() : prev.lastUpload },
        },
      };
    });
    const toast = useToastStore.getState().addToast;
    if (ev.status === 'uploaded') toast(`Uploaded ${ev.name}`, 'success', 2500);
    if (ev.status === 'error') {
      toast(`Could not upload ${ev.name}: ${ev.message}`, 'error', 10000);
      notifyDesktop('edit_failed', `Upload of ${ev.name} failed`, ev.message || 'Save the file again to retry.');
    }
  }).catch(() => {});

  return {
    edits: {},
    open: async (connectionId, remotePath) => {
      const editor = (await api.getSetting('external_editor').catch(() => null)) || undefined;
      const info = await api.editExternally(connectionId, remotePath, editor);
      set((s) => ({ edits: { ...s.edits, [info.id]: s.edits[info.id] ?? { ...info, status: 'watching' } } }));
    },
    stop: async (id) => {
      await api.stopExternalEdit(id);
      set((s) => {
        const { [id]: _gone, ...rest } = s.edits;
        return { edits: rest };
      });
    },
  };
});
