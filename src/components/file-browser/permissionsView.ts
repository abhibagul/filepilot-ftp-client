/** Permission modes as people think of them: who may read, change, open or run. */

export type Who = 'owner' | 'group' | 'others';
export type Can = 'read' | 'write' | 'run';
export const WHO: { id: Who; label: string }[] = [
  { id: 'owner', label: 'Owner' },
  { id: 'group', label: 'Group' },
  { id: 'others', label: 'Everyone' },
];
const BIT: Record<Can, number> = { read: 4, write: 2, run: 1 };
const AT: Record<Who, number> = { owner: 0, group: 1, others: 2 };

/** The mode ("755") from a listing's permissions ("drwxr-xr-x", "0644"), or a usual one. */
export function modeOf(perms: string | null | undefined, isDir: boolean): string {
  const p = (perms ?? '').trim();
  if (/^[0-7]{3,4}$/.test(p)) return p.slice(-3);
  const m = /^[-dlbcps]?([-r][-w][-xsStT])([-r][-w][-xsStT])([-r][-w][-xsStT])/.exec(p);
  if (m) {
    const d = (t: string) => (t[0] === 'r' ? 4 : 0) + (t[1] === 'w' ? 2 : 0) + (/[xst]/.test(t[2]) ? 1 : 0);
    return `${d(m[1])}${d(m[2])}${d(m[3])}`;
  }
  return isDir ? '755' : '644';
}

export const isMode = (m: string) => /^[0-7]{3}$/.test(m);

export function has(mode: string, who: Who, can: Can): boolean {
  return ((Number(mode[AT[who]]) || 0) & BIT[can]) !== 0;
}

export function toggle(mode: string, who: Who, can: Can): string {
  const digits = mode.split('').map(Number);
  digits[AT[who]] ^= BIT[can];
  return digits.join('');
}

/** "Owner can read and change · Group can read · Everyone else nothing". */
export function describe(mode: string, isDir: boolean): string {
  if (!isMode(mode)) return '';
  const words = (who: Who) => {
    const can = [has(mode, who, 'read') && 'read', has(mode, who, 'write') && 'change', has(mode, who, 'run') && (isDir ? 'open' : 'run')].filter(Boolean) as string[];
    if (can.length === 0) return 'nothing';
    return can.length === 1 ? can[0] : `${can.slice(0, -1).join(', ')} and ${can[can.length - 1]}`;
  };
  return WHO.map((w) => `${w.label}: ${words(w.id)}`).join(' · ');
}

/** A folder its owner cannot open (no x) cannot be listed or entered, not even by them. */
export const folderLocksOwnerOut = (mode: string) => isMode(mode) && !has(mode, 'owner', 'run');

export interface Preset {
  id: string;
  label: string;
  folders: string;
  files: string;
  detail: string;
}

export const PRESETS: Preset[] = [
  { id: 'web', label: 'Website', folders: '755', files: '644', detail: 'Everyone may read; only you may change. Usual for websites.' },
  { id: 'private', label: 'Private', folders: '700', files: '600', detail: 'Only you may read or change. For keys and configuration.' },
  { id: 'group', label: 'Shared with group', folders: '775', files: '664', detail: 'You and your group may change; everyone else may read.' },
];
