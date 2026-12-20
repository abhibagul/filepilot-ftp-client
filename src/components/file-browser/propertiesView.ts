/** What the Properties window says about a file's permissions and kind. */

/** "-rw-r--r--" → 644, or null when it isn't that form. */
export function octalOf(perms?: string | null): string | null {
  const m = /^[-dlbcps]?([-r][-w][-xsS])([-r][-w][-xsS])([-r][-w][-xtT])$/.exec(perms?.trim() ?? '');
  if (!m) return null;
  const digit = (t: string) => (t[0] === 'r' ? 4 : 0) + (t[1] === 'w' ? 2 : 0) + (/[xst]/.test(t[2]) ? 1 : 0);
  return `${digit(m[1])}${digit(m[2])}${digit(m[3])}`;
}

/** "Owner: read and write · Group: read · Others: read". */
export function permissionWords(perms?: string | null): string | null {
  const octal = octalOf(perms);
  if (!octal) return null;
  const words = (d: number) => {
    const can = [d & 4 && 'read', d & 2 && 'write', d & 1 && 'run'].filter(Boolean) as string[];
    if (can.length === 0) return 'nothing';
    return can.length === 1 ? can[0] : `${can.slice(0, -1).join(', ')} and ${can[can.length - 1]}`;
  };
  const [o, g, w] = octal.split('').map(Number);
  return `Owner: ${words(o)} · Group: ${words(g)} · Others: ${words(w)}`;
}

const IMAGE = /^(png|jpe?g|gif|webp|svg|ico|bmp|avif|tiff?)$/i;
const ARCHIVE = /^(zip|gz|tgz|tar|rar|7z|bz2|xz)$/i;
const CODE = /^(php|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|c|cpp|h|cs|sh|css|scss|html?|json|ya?ml|toml|xml|sql)$/i;

export type FileKind = 'folder' | 'link' | 'image' | 'archive' | 'code' | 'text';

export function kindOf(name: string, type: string): FileKind {
  if (type === 'directory') return 'folder';
  if (type === 'symlink') return 'link';
  const ext = name.includes('.') ? name.split('.').pop()! : '';
  if (IMAGE.test(ext)) return 'image';
  if (ARCHIVE.test(ext)) return 'archive';
  if (CODE.test(ext)) return 'code';
  return 'text';
}

/** "PNG image", "PHP file", "Folder", "Link", "File". */
export function kindLabel(name: string, type: string): string {
  const kind = kindOf(name, type);
  if (kind === 'folder') return 'Folder';
  if (kind === 'link') return 'Link';
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase() : '';
  if (!ext) return 'File';
  return kind === 'image' ? `${ext} image` : kind === 'archive' ? `${ext} archive` : `${ext} file`;
}
