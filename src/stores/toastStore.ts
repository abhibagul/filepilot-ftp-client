import { create } from 'zustand';

export interface ToastMessage {
  id: string;
  message: string;
  type: 'info' | 'success' | 'warning' | 'error';
  duration?: number;
  /** Buttons on the message (e.g. Undo); choosing one closes it. */
  actions?: ToastAction[];
  /** A bold line above the message. */
  title?: string;
  /** Who says it, in small letters under it (a plugin's name). */
  source?: string;
  /** Called once when it goes (closed, timed out or a button chosen). */
  onClose?: () => void;
}

export interface ToastExtra {
  title?: string;
  source?: string;
  onClose?: () => void;
}

export interface ToastAction {
  label: string;
  onClick: () => void;
}

interface ToastState {
  toasts: ToastMessage[];
  addToast: (message: string, type?: 'info' | 'success' | 'warning' | 'error', duration?: number, actions?: ToastAction[], extra?: ToastExtra) => string;
  removeToast: (id: string) => void;
}

/**
 * A message as people read it: errors raised in the app and glued into a
 * sentence read "Rename failed: Error: …"; the "Error: " goes.
 */
export const readableMessage = (message: string) => String(message).replace(/(^|: )(?:Error: )+/g, '$1');

export const useToastStore = create<ToastState>((set, get) => ({
  toasts: [],
  // Errors stay longer: they are often longer and need reading.
  addToast: (message, type = 'info', duration = type === 'error' ? 8000 : 4000, actions, extra) => {
    const id = Math.random().toString(36).substring(2, 9);
    set((state) => ({
      toasts: [...state.toasts, { id, message: readableMessage(message), type, duration, actions, ...extra }],
    }));

    // Auto-dismiss
    if (duration > 0) {
      setTimeout(() => {
        const gone = get().toasts.find((t) => t.id === id);
        set((state) => ({
          toasts: state.toasts.filter((t) => t.id !== id),
        }));
        gone?.onClose?.();
      }, duration);
    }
    return id;
  },
  removeToast: (id) => {
    const gone = get().toasts.find((t) => t.id === id);
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    }));
    gone?.onClose?.();
  },
}));
