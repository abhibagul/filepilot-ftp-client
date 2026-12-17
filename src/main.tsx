import React from 'react';
import ReactDOM from 'react-dom/client';
import './fonts';
import { installFocusTrap } from './lib/focusTrap';
import { startLogListener } from './stores/logStore';
import { startTransferReportListener, useTransferStore } from './stores/transferStore';
import { restoreDurable } from './lib/durableStorage';
import { installErrorLogging } from './lib/errorLogging';
import { startUpdateChecks } from './stores/updateStore';
import { installNotifications } from './lib/notifications';
import { installKeyboardNav } from './lib/keyboardNav';
import { initA11yPrefs } from './lib/a11yPrefs';

installErrorLogging();
installNotifications();
installFocusTrap();
installKeyboardNav();
initA11yPrefs();
startLogListener();
startTransferReportListener();
// The saved global speed limit (shown in the Transfers panel).
setTimeout(() => void useTransferStore.getState().loadGlobalLimit(), 1500);

// Platform class for platform-specific styling (see index.css).
if (/Linux/i.test(navigator.userAgent) && !/Android/i.test(navigator.userAgent)) {
  document.documentElement.classList.add('platform-linux');
}

// Disable the browser's default context menu for a native desktop feel (the
// app renders its own context menus) — except in text fields, where the
// built-in Cut/Copy/Paste menu is the only way to paste with the mouse. The
// code editor and terminals bring their own menus.
document.addEventListener('contextmenu', (e) => {
  const target = e.target as HTMLElement | null;
  const editable =
    target &&
    (target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLInputElement &&
        !['checkbox', 'radio', 'button', 'submit', 'range', 'color', 'file'].includes(target.type)) ||
      target.isContentEditable) &&
    !target.closest('.monaco-editor, .xterm');
  if (!editable) e.preventDefault();
});

async function start() {
  // Browser-only development aid: fake Tauri IPC when the UI runs in a plain
  // browser (`vite dev` without Tauri). Never bundled into production builds.
  if (import.meta.env.DEV && !(window as any).__TAURI_INTERNALS__) {
    await import('./mock-tauri');
  }

  // Hooks for the end-to-end tests (scripts/e2e). Only in `vite build --mode e2e`.
  if (import.meta.env.MODE === 'e2e') {
    await import('./e2e/hooks');
  }

  // Scripts, automations and pinned items from the database (see
  // durableStorage) must be in place before the stores read them.
  await restoreDurable();
  const { default: App } = await import('./App');
  void startUpdateChecks();

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}

void start();
