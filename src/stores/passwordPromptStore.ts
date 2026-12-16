import { create } from 'zustand';

export interface PasswordAnswer {
  password: string;
  /** Save it to the system keychain once the login works. */
  remember: boolean;
}

interface PasswordRequest {
  title: string;
  message: string;
  /** Shown above the field, e.g. "bob @ ftp.example.com". */
  account: string;
  /** The previous attempt was rejected. */
  rejected: boolean;
  resolve: (answer: PasswordAnswer | null) => void;
}

interface PasswordPromptState {
  request: PasswordRequest | null;
  ask: (r: Omit<PasswordRequest, 'resolve'>) => Promise<PasswordAnswer | null>;
  close: (answer: PasswordAnswer | null) => void;
}

/** The "Enter password" dialog used when a saved connection has no password
 *  (e.g. imported without one) or the server rejected it. */
export const usePasswordPromptStore = create<PasswordPromptState>((set, get) => ({
  request: null,
  ask: (r) =>
    new Promise((resolve) => {
      get().request?.resolve(null);
      set({ request: { ...r, resolve } });
    }),
  close: (answer) => {
    const r = get().request;
    set({ request: null });
    r?.resolve(answer);
  },
}));
