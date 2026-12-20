// Settings → General → Running in the background.
import { MonitorDown, Pause, Power } from 'lucide-react';
import { SettingRow } from './PreferencesCards';
import { Select } from '../../ui/Select';
import { setAutostart, setCloseMode, setPaused, useBackground, type CloseMode } from '../../../lib/background';
import { useToastStore } from '../../../stores/toastStore';
import { automaticWorkflowCount } from '../../../stores/workflowStore';

export function BackgroundCards() {
  const { closeMode, autostart, paused } = useBackground();
  const count = automaticWorkflowCount();
  return (
    <>
      <SettingRow
        icon={<MonitorDown size={14} />}
        title="When you close the window"
        description={`Workflows that run on a schedule or when files appear only run while FilePilot runs${count ? ` (you have ${count})` : ''}. In the tray, next to the clock, it keeps running them; click its icon to open the window.`}
      >
        <div className="max-w-xs mt-2">
          <Select
            value={closeMode}
            onChange={(v) => void setCloseMode(v as CloseMode)}
            aria-label="When you close the window"
            options={[
              { value: 'ask', label: 'Ask me', description: 'Asked when such workflows are set up' },
              { value: 'tray', label: 'Keep running in the tray', description: 'Workflows keep running' },
              { value: 'quit', label: 'Quit', description: 'Workflows stop until you open FilePilot' },
            ]}
          />
        </div>
      </SettingRow>
      <SettingRow
        icon={<Power size={14} />}
        title="Start FilePilot when I sign in"
        description="It starts in the tray, without a window, so scheduled workflows run after a restart too."
        checked={autostart}
        onChange={(on) =>
          void setAutostart(on).catch((e) => useToastStore.getState().addToast(`Could not change it: ${e}`, 'error'))
        }
      />
      <SettingRow
        icon={<Pause size={14} />}
        title="Pause workflows that run by themselves"
        description="Scheduled and folder-watching workflows wait until you turn this off. Also in the tray icon's menu."
        checked={paused}
        onChange={(on) => void setPaused(on)}
      />
    </>
  );
}
