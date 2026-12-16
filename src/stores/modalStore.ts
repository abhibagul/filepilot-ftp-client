import { create } from 'zustand';

export interface ConfirmOptions {
  /** Red styling, for destructive actions (e.g. on a production server). */
  danger?: boolean;
  confirmLabel?: string;
}

interface ConfirmConfig extends ConfirmOptions {
  title: string;
  message: string;
  resolve: (value: boolean) => void;
}

interface PromptConfig {
  title: string;
  message: string;
  defaultValue?: string;
  placeholder?: string;
  resolve: (value: string | null) => void;
}

interface ModalState {
  confirmConfig: ConfirmConfig | null;
  promptConfig: PromptConfig | null;
  
  confirm: (title: string, message: string, options?: ConfirmOptions) => Promise<boolean>;
  prompt: (title: string, message: string, defaultValue?: string, placeholder?: string) => Promise<string | null>;
  closeConfirm: (value: boolean) => void;
  closePrompt: (value: string | null) => void;
}

export const useModalStore = create<ModalState>((set, get) => ({
  confirmConfig: null,
  promptConfig: null,
  
  confirm: (title: string, message: string, options?: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      // A dialog already open is answered "no" rather than left waiting.
      get().confirmConfig?.resolve(false);
      set({ confirmConfig: { title, message, ...options, resolve } });
    });
  },
  
  prompt: (title: string, message: string, defaultValue?: string, placeholder?: string) => {
    return new Promise<string | null>((resolve) => {
      get().promptConfig?.resolve(null);
      set({ promptConfig: { title, message, defaultValue, placeholder, resolve } });
    });
  },
  
  closeConfirm: (value: boolean) => {
    const config = get().confirmConfig;
    if (config) {
      config.resolve(value);
    }
    set({ confirmConfig: null });
  },
  
  closePrompt: (value: string | null) => {
    const config = get().promptConfig;
    if (config) {
      config.resolve(value);
    }
    set({ promptConfig: null });
  },
}));
