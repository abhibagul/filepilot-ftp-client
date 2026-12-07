import { create } from 'zustand';

type Theme = 'dark' | 'light';

interface ThemeState {
  theme: Theme;
  toggleTheme: () => void;
  setTheme: (theme: Theme) => void;
}

/**
 * Tell the OS which theme the app uses. Native parts of the UI follow the OS
 * theme, not our CSS: on Linux the open list of a <select> is a GTK menu, and
 * with a light GTK theme it was white while our dark theme made its text
 * near-white too (unreadable). On Linux this sets GTK's dark preference for
 * the app; on Windows/macOS it also themes the title bar.
 */
function syncNativeTheme(theme: Theme) {
  if (typeof window === 'undefined' || !(window as any).__TAURI_INTERNALS__) return;
  import('@tauri-apps/api/window')
    .then(({ getCurrentWindow }) => getCurrentWindow().setTheme(theme))
    .catch((err) => console.warn('Could not set the native window theme:', err));
}

function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.classList.remove('dark', 'light');
  root.classList.add(theme);
  // Form controls and their popups drawn by the web engine follow this.
  root.style.colorScheme = theme;
  syncNativeTheme(theme);
}

const getInitialTheme = (): Theme => {
  const saved = localStorage.getItem('filepilot-theme');
  const theme: Theme = saved === 'light' ? 'light' : 'dark';
  applyTheme(theme);
  return theme;
};

export const useThemeStore = create<ThemeState>((set) => ({
  theme: getInitialTheme(),

  toggleTheme: () => {
    set((state) => {
      const next: Theme = state.theme === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      localStorage.setItem('filepilot-theme', next);
      return { theme: next };
    });
  },

  setTheme: (theme: Theme) => {
    applyTheme(theme);
    localStorage.setItem('filepilot-theme', theme);
    set({ theme });
  },
}));
