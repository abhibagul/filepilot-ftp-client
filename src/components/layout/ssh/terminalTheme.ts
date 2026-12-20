import type { ITheme } from 'xterm';

/**
 * Terminal colours that belong to the app's theme: a deep blue-green on dark,
 * paper white on light (ANSI colours darkened to read on white).
 */
const DARK: ITheme = {
  background: '#04141c',
  foreground: '#dce7ea',
  cursor: '#00b857',
  cursorAccent: '#04141c',
  selectionBackground: 'rgba(0, 184, 87, 0.28)',
  black: '#1c2d38',
  red: '#f87171',
  green: '#34d399',
  yellow: '#facc15',
  blue: '#60a5fa',
  magenta: '#c084fc',
  cyan: '#2dd4bf',
  white: '#cbd5e1',
  brightBlack: '#64748b',
  brightRed: '#fca5a5',
  brightGreen: '#00e06b',
  brightYellow: '#fde047',
  brightBlue: '#93c5fd',
  brightMagenta: '#d8b4fe',
  brightCyan: '#5eead4',
  brightWhite: '#f8fafc',
};

const LIGHT: ITheme = {
  background: '#ffffff',
  foreground: '#1c2d38',
  cursor: '#00804a',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(0, 184, 87, 0.22)',
  black: '#1c2d38',
  red: '#c8312b',
  green: '#0a7f45',
  yellow: '#946200',
  blue: '#1f5fbf',
  magenta: '#9b37b0',
  cyan: '#0b7c84',
  white: '#6b7a83',
  brightBlack: '#56656e',
  brightRed: '#e04f48',
  brightGreen: '#0f9d58',
  brightYellow: '#a87400',
  brightBlue: '#2f74d8',
  brightMagenta: '#b04bc4',
  brightCyan: '#0e959c',
  // "Bright white" text must still show on white.
  brightWhite: '#1c2d38',
};

export function terminalTheme(theme: 'light' | 'dark' | string): ITheme {
  return theme === 'light' ? LIGHT : DARK;
}
