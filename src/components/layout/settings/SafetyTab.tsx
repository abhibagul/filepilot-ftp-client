/** Settings → Safety: the safety nets, each on or off. */
import { Trash2, ShieldCheck, KeyRound, Undo2, ListChecks } from 'lucide-react';
import { useSafetyStore } from '../../../lib/safety';
import { SettingRow, SettingsSection, Switch } from './PreferencesCards';
import { Select } from '../../ui/Select';

const KEEP_DAYS = [7, 14, 30, 60, 90];

export function SafetyTab() {
  const s = useSafetyStore();
  return (
    <div className="space-y-8 text-left">
      <SettingsSection title="Deleting" description="What happens to files you delete.">
        <SettingRow
          icon={<Trash2 size={14} />}
          title="Deleting moves to a bin"
          description="On a server, deleted files go to a FilePilot bin on that server (in your login folder, never in a website folder), where you can put them back. On this computer, they go to the Recycle Bin. Off: deleting erases at once."
          checked={s.bin}
          onChange={(v) => void s.update({ bin: v })}
        />
        {s.bin && (
          <div className="flex items-center justify-between gap-3 px-4 py-3 bg-surface-3 rounded-2xl border border-border">
            <div>
              <div className="text-xs font-extrabold text-text-primary">Keep deleted files for</div>
              <div className="text-[11px] text-text-secondary">Older ones are erased from the bin the next time you delete on that server.</div>
            </div>
            <Select
              aria-label="Keep deleted files for"
              value={s.binDays}
              onChange={(v) => void s.update({ binDays: Number(v) })}
              size="sm"
              fullWidth={false}
              options={KEEP_DAYS.map((d) => ({ value: d, label: `${d} days` }))}
            />
          </div>
        )}
      </SettingsSection>

      <SettingsSection title="Before big changes" description="Knowing how much a change touches.">
        <SettingRow
          icon={<ListChecks size={14} />}
          title="Say how much a delete covers"
          description="Before deleting folders, or many files at once, count what that is on the server and say it in the question: “This covers 1,240 files (3.2 GB) in 3 folders.” Counting stops after 5 seconds on very large folders."
          checked={s.preview}
          onChange={(v) => void s.update({ preview: v })}
        >
          {s.preview && (
            <div className="flex items-center justify-between gap-3">
              <span className="text-[11px] text-text-secondary">Also for files without folders, from</span>
              <Select
                aria-label="Count from how many files"
                value={s.previewFiles}
                onChange={(v) => void s.update({ previewFiles: Number(v) })}
                size="sm"
                fullWidth={false}
                options={[10, 25, 50, 100, 250].map((n) => ({ value: n, label: `${n} files` }))}
              />
            </div>
          )}
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Undo" description="Taking back a change to files.">
        <SettingRow
          icon={<Undo2 size={14} />}
          title="Ctrl+Z undoes the last file change"
          description="Undo the last rename (or batch rename) and delete, newest first; the last 20 are kept until FilePilot closes. A delete can be undone while it is in the bin. Nothing is overwritten: an undo whose name is taken now stops and says so."
          checked={s.undo}
          onChange={(v) => void s.update({ undo: v })}
        />
      </SettingsSection>

      <SettingsSection title="Transfers" description="Making sure copies are exact.">
        <SettingRow
          icon={<ShieldCheck size={14} />}
          title="Verify every transfer"
          description="After each upload or download, compare SHA-256 checksums of the original and the copy; a mismatch fails the transfer (with Retry). SFTP servers compute the checksum themselves, so this costs no download; files on this computer are read locally."
          checked={s.verify}
          onChange={(v) => void s.update({ verify: v })}
        >
          {s.verify && (
            <label className="flex items-start justify-between gap-3 cursor-pointer">
              <span className="text-[11px] text-text-secondary leading-normal">
                <span className="font-semibold text-text-primary">Also on FTP and cloud storage.</span> They cannot compute checksums, so the copy is read back: large transfers take about twice as long.
              </span>
              <Switch checked={s.verifyReadBack} onChange={(v) => void s.update({ verifyReadBack: v })} label="Also verify on FTP and cloud storage" />
            </label>
          )}
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Permissions" description="When a server says no.">
        <SettingRow
          icon={<KeyRound size={14} />}
          title="Offer to use sudo"
          description="When an SFTP server refuses an upload, rename, new folder, delete, save or permission change for lack of permission, offer to do it as superuser with your saved password (it goes to sudo over the encrypted connection, never in a command or the logs). Off: it just fails."
          checked={s.sudo}
          onChange={(v) => void s.update({ sudo: v })}
        />
      </SettingsSection>
    </div>
  );
}
