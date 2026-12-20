import React from 'react';
import { installExitAnimations } from './lib/motion';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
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
// Dialogs, menus and panels leave gently (not with Reduce motion).
installExitAnimations();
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
      <ErrorBoundary what="FilePilot" full>
        <App />
      </ErrorBoundary>
    </React.StrictMode>
  );
}

// Starting failed before anything could be drawn: say so, and show the
// window (else the splash screen would stay up for good).
void start().catch((err) => {
  console.error('FilePilot could not start:', err);
  const root = document.getElementById('root');
  if (root) {
    root.innerHTML = '';
    const box = document.createElement('div');
    box.style.cssText = 'font: 13px system-ui, sans-serif; padding: 32px; color: #ddd; background: #111; height: 100vh;';
    const title = document.createElement('p');
    title.textContent = 'FilePilot could not start.';
    title.style.fontWeight = '600';
    const detail = document.createElement('pre');
    detail.textContent = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err);
    detail.style.whiteSpace = 'pre-wrap';
    const again = document.createElement('button');
    again.textContent = 'Try again';
    again.onclick = () => window.location.reload();
    box.append(title, detail, again);
    root.append(box);
  }
  void import('@tauri-apps/api/core').then(({ invoke }) => invoke('close_splashscreen')).catch(() => {});
});
