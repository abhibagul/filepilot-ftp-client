import { Minus, Plus, RotateCcw, Type, Wind, Keyboard, AudioLines } from 'lucide-react';
import { useA11yPrefs, ZOOM_STEPS, type MotionPref } from '../../../lib/a11yPrefs';
import { MOD } from '../../../lib/shortcuts';
import { SettingsSection, settingsCard } from './PreferencesCards';

const percent = (z: number) => `${Math.round(z * 100)}%`;

const stepButton =
  'w-8 h-8 rounded-lg flex items-center justify-center border border-border bg-surface-1 hover:bg-surface-hover text-text-primary cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';

export function AccessibilityTab({ onShowShortcuts }: { onShowShortcuts: () => void }) {
  const { zoom, motion, setZoom, zoomIn, zoomOut, setMotion } = useA11yPrefs();

  return (
    <div className="space-y-8 text-left">
      <SettingsSection title="Size" description="Make text, icons and everything else bigger or smaller.">
        <div className={settingsCard}>
          <div className="flex items-center gap-2">
            <Type size={14} className="text-[#00b857]" aria-hidden />
            <span id="zoom-label" className="font-extrabold text-text-primary text-xs">
              Size of everything
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={zoomOut} disabled={zoom <= ZOOM_STEPS[0]} aria-label="Smaller" title={`Smaller (${MOD}+−)`} className={stepButton}>
              <Minus size={14} />
            </button>
            <div role="radiogroup" aria-labelledby="zoom-label" className="flex flex-wrap gap-1 p-1 rounded-xl bg-surface-1 border border-border">
              {ZOOM_STEPS.map((z) => (
                <button
                  key={z}
                  type="button"
                  role="radio"
                  aria-checked={Math.abs(zoom - z) < 0.001}
                  tabIndex={Math.abs(zoom - z) < 0.001 ? 0 : -1}
                  onClick={() => setZoom(z)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                      e.preventDefault();
                      zoomIn();
                    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                      e.preventDefault();
                      zoomOut();
                    }
                  }}
                  className={`h-7 px-2.5 rounded-lg text-[11px] font-semibold border-none cursor-pointer tabular-nums ${
                    Math.abs(zoom - z) < 0.001 ? 'bg-[#00b857] text-white' : 'bg-transparent text-text-secondary hover:bg-surface-hover hover:text-text-primary'
                  }`}
                >
                  {percent(z)}
                </button>
              ))}
            </div>
            <button type="button" onClick={zoomIn} disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]} aria-label="Bigger" title={`Bigger (${MOD}+=)`} className={stepButton}>
              <Plus size={14} />
            </button>
            {zoom !== 1 && (
              <button
                type="button"
                onClick={() => setZoom(1)}
                className="h-8 px-3 rounded-lg flex items-center gap-1.5 border border-border bg-surface-1 hover:bg-surface-hover text-[11px] font-semibold text-text-secondary cursor-pointer"
              >
                <RotateCcw size={12} aria-hidden /> Normal size
              </button>
            )}
          </div>
          <p className="text-[11px] text-text-secondary">
            Anywhere in FilePilot: <kbd className="font-mono">{MOD}</kbd> + <kbd className="font-mono">=</kbd> bigger,{' '}
            <kbd className="font-mono">{MOD}</kbd> + <kbd className="font-mono">−</kbd> smaller, <kbd className="font-mono">{MOD}</kbd> +{' '}
            <kbd className="font-mono">0</kbd> normal.
          </p>
        </div>
      </SettingsSection>

      <SettingsSection title="Motion" description="Animations such as fading dialogs, sliding panels and pulsing dots.">
        <div className={settingsCard}>
          <div className="flex items-center gap-2">
            <Wind size={14} className="text-[#00b857]" aria-hidden />
            <span id="motion-label" className="font-extrabold text-text-primary text-xs">
              Animations
            </span>
          </div>
          <div role="radiogroup" aria-labelledby="motion-label" className="space-y-2">
            {(
              [
                ['system', 'Follow my computer’s setting', 'Reduced when “Show animations” is off in Windows, or “Reduce motion” is on in macOS.'],
                ['reduce', 'Always reduce animations', 'Things appear and change at once.'],
              ] as [MotionPref, string, string][]
            ).map(([value, label, hint]) => (
              <label key={value} className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="radio"
                  name="motion"
                  value={value}
                  checked={motion === value}
                  onChange={() => setMotion(value)}
                  className="mt-0.5 accent-[#00b857] cursor-pointer"
                />
                <span>
                  <span className="block text-xs text-text-primary font-semibold">{label}</span>
                  <span className="block text-[11px] text-text-secondary">{hint}</span>
                </span>
              </label>
            ))}
          </div>
        </div>
      </SettingsSection>

      <SettingsSection title="Keyboard and screen readers">
        <div className={`${settingsCard} !space-y-0 !p-0 divide-y divide-border`}>
          <div className="flex items-start gap-3 p-4">
            <Keyboard size={14} className="text-[#00b857] mt-0.5 shrink-0" aria-hidden />
            <div className="space-y-1.5 min-w-0">
              <p className="text-xs font-extrabold text-text-primary">Everything works with the keyboard</p>
              <p className="text-[11px] text-text-secondary leading-relaxed">
                Tab moves between controls, F6 between the parts of the window (sidebar, toolbar, tabs, file lists,
                transfers). In a file list the arrow keys move, Enter opens, Space selects and Shift+F10 opens the menu.
              </p>
              <button
                type="button"
                onClick={onShowShortcuts}
                className="text-[11px] font-semibold text-brand-500 hover:underline bg-transparent border-none p-0 cursor-pointer"
              >
                See all keyboard shortcuts
              </button>
            </div>
          </div>
          <div className="flex items-start gap-3 p-4">
            <AudioLines size={14} className="text-[#00b857] mt-0.5 shrink-0" aria-hidden />
            <div className="space-y-1 min-w-0">
              <p className="text-xs font-extrabold text-text-primary">Screen readers</p>
              <p className="text-[11px] text-text-secondary leading-relaxed">
                Buttons, lists, tabs and dialogs are labelled for screen readers such as Narrator, NVDA and VoiceOver, and
                messages such as “Upload finished” are read out.
              </p>
            </div>
          </div>
        </div>
      </SettingsSection>
    </div>
  );
}
