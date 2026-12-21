/** Which system FilePilot runs on, as plugins name it. */
export type Platform = 'windows' | 'mac' | 'linux';

export function platformName(): Platform {
  const ua = typeof navigator === 'undefined' ? '' : `${navigator.platform || ''} ${navigator.userAgent || ''}`;
  if (/Win/i.test(ua)) return 'windows';
  if (/Mac|iPhone|iPad/i.test(ua)) return 'mac';
  return 'linux';
}
