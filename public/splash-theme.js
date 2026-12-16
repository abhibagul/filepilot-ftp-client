// Same look as the app: it saves the theme in this browser storage.
// (A separate file: the content security policy blocks inline scripts.)
try {
  if (localStorage.getItem('filepilot-theme') === 'light') {
    document.documentElement.classList.add('light');
  }
} catch (_) {
  // No storage: keep the dark look.
}
