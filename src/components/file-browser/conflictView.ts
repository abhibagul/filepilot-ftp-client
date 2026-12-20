/** What the "file already exists" question shows and offers. */

export type ConflictAction = 'overwrite' | 'newer' | 'differentSize' | 'differentSizeOrNewer' | 'rename' | 'skip';

export interface FileFacts {
  size: number;
  /** ms since 1970, 0 when unknown */
  time: number;
}

/** "Keep both": the incoming file as "name (2).ext", free in the folder and among names already picked. */
export function keepBothName(name: string, taken: string[]): string {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let i = 2; ; i++) {
    const out = `${stem} (${i})${ext}`;
    if (!used.has(out.toLowerCase())) return out;
  }
}

/** One line comparing the two: "The incoming file is newer and larger." */
export function comparison(incoming: FileFacts, existing: FileFacts | null): string {
  if (!existing) return '';
  const parts: string[] = [];
  if (incoming.time && existing.time && incoming.time !== existing.time) parts.push(incoming.time > existing.time ? 'newer' : 'older');
  if (incoming.size !== existing.size) parts.push(incoming.size > existing.size ? 'larger' : 'smaller');
  if (parts.length === 0) return 'Both have the same size and date: they are probably the same file.';
  return `The incoming file is ${parts.join(' and ')}.`;
}

/** Would `action` replace the existing file? */
export function replaces(action: ConflictAction, incoming: FileFacts, existing: FileFacts | null): boolean {
  if (action === 'overwrite' || action === 'rename') return true;
  if (action === 'skip') return false;
  const ex = existing ?? { size: 0, time: 0 };
  const newer = incoming.time > ex.time;
  const differs = incoming.size !== ex.size;
  if (action === 'newer') return newer;
  if (action === 'differentSize') return differs;
  return differs || newer;
}

/** The button's words for a choice. */
export function confirmLabel(action: ConflictAction): string {
  switch (action) {
    case 'rename':
      return 'Keep both';
    case 'skip':
      return 'Skip';
    case 'overwrite':
      return 'Replace';
    default:
      return 'Continue';
  }
}
