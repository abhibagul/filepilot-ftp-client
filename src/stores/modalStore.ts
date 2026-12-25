import { create } from 'zustand';

export interface ConfirmOptions {
  /** Red styling, for destructive actions (e.g. on a production server). */
  danger?: boolean;
  confirmLabel?: string;
  /** The other button's words (default "Cancel"), e.g. "Quit". */
  cancelLabel?: string;
  /**
   * A box to tick under the message (Delete: "Delete permanently"). Ticked,
   * the button takes `confirmLabel` and turns red.
   */
  checkbox?: { label: string; hint?: string; confirmLabel?: string; /** Ticked, nothing turns red (a plugin's own question). */ neutral?: boolean };
  /** Who asks, in small letters by the buttons (a plugin's name). */
  source?: string;
}

interface ConfirmConfig extends ConfirmOptions {
  title: string;
  message: string;
  resolve: (value: boolean, checked: boolean) => void;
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
  /** confirm, and whether the box (options.checkbox) was ticked. */
  confirmWithCheckbox: (title: string, message: string, options: ConfirmOptions) => Promise<{ ok: boolean; checked: boolean }>;
  prompt: (title: string, message: string, defaultValue?: string, placeholder?: string) => Promise<string | null>;
  closeConfirm: (value: boolean, checked?: boolean) => void;
  closePrompt: (value: string | null) => void;
}

export const useModalStore = create<ModalState>((set, get) => ({
  confirmConfig: null,
  promptConfig: null,
  
  confirm: (title: string, message: string, options?: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      // A dialog already open is answered "no" rather than left waiting.
      get().confirmConfig?.resolve(false, false);
      set({ confirmConfig: { title, message, ...options, resolve: (v) => resolve(v) } });
    });
  },

  confirmWithCheckbox: (title, message, options) => {
    return new Promise<{ ok: boolean; checked: boolean }>((resolve) => {
      get().confirmConfig?.resolve(false, false);
      set({ confirmConfig: { title, message, ...options, resolve: (ok, checked) => resolve({ ok, checked: ok && checked }) } });
    });
  },
  
  prompt: (title: string, message: string, defaultValue?: string, placeholder?: string) => {
    return new Promise<string | null>((resolve) => {
      get().promptConfig?.resolve(null);
      set({ promptConfig: { title, message, defaultValue, placeholder, resolve } });
    });
  },
  
  closeConfirm: (value: boolean, checked = false) => {
    const config = get().confirmConfig;
    if (config) {
      config.resolve(value, checked);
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
