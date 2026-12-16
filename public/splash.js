// Splash screen progress (a separate file: the content security policy blocks inline scripts).
const footerEl = document.getElementById('footer');
const trackEl = document.getElementById('track');
const barEl = document.getElementById('bar');
const statusEl = document.getElementById('status');
const versionEl = document.getElementById('version');
const tipEl = document.getElementById('tip');

let shown = 0;

function update(percent, text) {
  // Never move backwards: an event and the first status query can cross.
  if (percent < shown) return;
  shown = percent;
  barEl.style.width = `${Math.max(4, percent)}%`;
  trackEl.setAttribute('aria-valuenow', String(percent));
  if (text) statusEl.textContent = text;
  const failed = percent >= 100 && text && text !== 'Ready';
  footerEl.classList.toggle('error', !!failed);
  barEl.classList.toggle('done', percent >= 100);
}

function showVersion(version) {
  if (!version) return;
  versionEl.textContent = `v${version}`;
  versionEl.classList.add('shown');
}

// Something useful to read while waiting: a tip, a different one each start.
const TIPS = [
  ['Press', 'Ctrl+K', 'to run any command'],
  ['Press', 'Ctrl+P', 'to jump to a file'],
  ['Press', 'F6', 'to move between parts of the window'],
  ['Press', 'Ctrl+N', 'for a new connection'],
  ['Press', 'Ctrl+Enter', 'to transfer the selected files'],
  ['Press', '?', 'to see every keyboard shortcut'],
  ['Press', 'Ctrl+L', 'to type a folder path'],
  ['Press', 'Ctrl+T', 'for a new tab'],
  ['Drag files from Explorer or Finder onto a pane to upload them'],
  ['Right-click a folder to pin it for quick access'],
];

function renderTip(tip) {
  tipEl.textContent = '';
  if (tip.length === 1) {
    tipEl.textContent = tip[0];
    return;
  }
  const [before, key, after] = tip;
  const kbd = document.createElement('kbd');
  kbd.textContent = key;
  tipEl.append(`${before} `, kbd, ` ${after}`);
}

let tipIndex = Math.floor(Math.random() * TIPS.length);
function nextTip() {
  tipEl.classList.add('out');
  setTimeout(() => {
    renderTip(TIPS[tipIndex % TIPS.length]);
    tipIndex += 1;
    tipEl.classList.remove('out');
  }, 350);
}
setTimeout(nextTip, 450);
setInterval(nextTip, 3200);

const tauri = window.__TAURI__;
if (tauri) {
  // Progress sent before this page loaded is only in the status query.
  tauri.event
    .listen('splash-status', (event) => update(event.payload.percent, event.payload.text))
    .catch(() => {});
  tauri.core
    .invoke('get_splash_status')
    .then((s) => {
      showVersion(s.version);
      if (s.text) update(s.percent, s.text);
    })
    .catch(() => {});
} else {
  // Browser preview: walk through the steps.
  const steps = [
    [10, 'Starting up…'],
    [30, 'Opening your connections…'],
    [60, 'Loading settings…'],
    [80, 'Starting scheduled tasks…'],
    [100, 'Ready'],
  ];
  steps.forEach(([percent, text], i) => setTimeout(() => update(percent, text), 300 + i * 350));
}

update(0, '');
