/**
 * The safety switches (Settings → Safety). All on by default; each can be
 * turned off. Saved with the app's settings (so they travel with backups).
 */
import { create } from 'zustand';
import { getSetting, saveSetting } from './tauri-api';

export interface SafetySettings {
  /** Deleting on a server moves to its bin; on this computer, to the Recycle Bin. */
  bin: boolean;
  /** Days the bin keeps what was deleted. */
  binDays: number;
  /** Ctrl+Z undoes the last rename, move or delete. */
  undo: boolean;
  /** Deleting or moving many files first says what it covers. */
  preview: boolean;
  /** From how many files the preview shows. */
  previewFiles: number;
  /** Compare checksums after each transfer, where the server computes them (SSH) or on this computer. */
  verify: boolean;
  /** Also where the server cannot: by reading the copy back (slower). */
  verifyReadBack: boolean;
  /** Offer to finish as superuser what the server refused for permission. */
  sudo: boolean;
}

export const SAFETY_DEFAULTS: SafetySettings = { bin: true, binDays: 30, undo: true, preview: true, previewFiles: 50, verify: true, verifyReadBack: false, sudo: true };

/** Setting keys; verify is the transfer engine's own `integrity_check`. */
const KEYS: Record<keyof SafetySettings, string> = {
  bin: 'safety_bin',
  binDays: 'safety_bin_days',
  undo: 'safety_undo',
  preview: 'safety_preview',
  previewFiles: 'safety_preview_files',
  verify: 'integrity_check',
  verifyReadBack: 'integrity_read_back',
  sudo: 'safety_sudo',
};

interface SafetyState extends SafetySettings {
  loaded: boolean;
  load: () => Promise<void>;
  update: (patch: Partial<SafetySettings>) => Promise<void>;
}

const parse = <K extends keyof SafetySettings>(key: K, raw: string | null): SafetySettings[K] => {
  const d = SAFETY_DEFAULTS[key];
  if (raw === null || raw === undefined || raw === '') return d;
  if (typeof d === 'boolean') return (raw === 'true') as SafetySettings[K];
  const n = Number(raw);
  return (Number.isFinite(n) && n > 0 ? n : d) as SafetySettings[K];
};

export const useSafetyStore = create<SafetyState>((set) => ({
  ...SAFETY_DEFAULTS,
  loaded: false,

  load: async () => {
    const entries = await Promise.all(
      (Object.keys(KEYS) as (keyof SafetySettings)[]).map(async (k) => [k, parse(k, await getSetting(KEYS[k]).catch(() => null))] as const),
    );
    set({ ...(Object.fromEntries(entries) as unknown as SafetySettings), loaded: true });
  },

  update: async (patch) => {
    set(patch);
    await Promise.all((Object.keys(patch) as (keyof SafetySettings)[]).map((k) => saveSetting(KEYS[k], String(patch[k]))));
  },
}));
