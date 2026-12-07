// Splash screen progress (a separate file: the content security policy blocks inline scripts).
const progressEl = document.getElementById('progress');
const statusEl = document.getElementById('status');

function updateProgress(percent, text) {
  progressEl.style.width = `${percent}%`;
  statusEl.textContent = text;
}

// Listen for real-time initialization events from Rust backend
if (window.__TAURI__) {
  window.__TAURI__.event.listen('splash-status', (event) => {
    const { percent, text } = event.payload;
    updateProgress(percent, text);
  });
} else {
  // Fallback simulation for browser previews
  const milestones = [
    { percent: 10, text: 'Loading native configuration...' },
    { percent: 25, text: 'Resolving database connections...' },
    { percent: 45, text: 'Loading profile synchronization metadata...' },
    { percent: 65, text: 'Initializing external KMS adapters...' },
    { percent: 85, text: 'Loading extensions and macros...' },
    { percent: 95, text: 'Starting secure user session...' },
    { percent: 100, text: 'Ready' }
  ];

  let currentStep = 0;
  function runMilestones() {
    if (currentStep < milestones.length) {
      const milestone = milestones[currentStep];
      updateProgress(milestone.percent, milestone.text);
      currentStep++;
      const nextDelay = currentStep === milestones.length - 1 ? 400 : 250;
      setTimeout(runMilestones, nextDelay);
    }
  }
  setTimeout(runMilestones, 150);
}
