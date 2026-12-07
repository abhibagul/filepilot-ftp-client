/** Tell the automations something happened (see stores/automationStore).
 *  A window event keeps stores from importing the automation engine. */
export function emitAutomationEvent(event: { type: string; [key: string]: unknown }) {
  window.dispatchEvent(new CustomEvent('filepilot:automation', { detail: event }));
}
