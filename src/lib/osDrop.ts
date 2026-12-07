/**
 * Files and folders dropped onto the window from Explorer / Finder.
 *
 * Tauri's native drop handler is disabled (it would break the UI's own
 * drag & drop), and the browser never reveals a dropped file's real path.
 * So the contents are streamed to the backend, which stages them in a temp
 * folder; the staged copies are then transferred like any local file.
 */
import { invoke } from '@tauri-apps/api/core';

const CHUNK = 8 * 1024 * 1024;

export interface StagedItem {
  name: string;
  /** Absolute local path of the staged copy. */
  path: string;
  size: number;
}

/** True when a drag carries files from the operating system. */
export function isOsFileDrag(dt: DataTransfer | null): boolean {
  return !!dt && Array.from(dt.types).includes('Files');
}

function base64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fileOf(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

async function readAll(dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = dir.createReader();
  const out: FileSystemEntry[] = [];
  // readEntries returns results in batches until an empty batch.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (batch.length === 0) return out;
    out.push(...batch);
  }
}

async function stageFile(session: string, relative: string, file: File, onBytes: (n: number) => void) {
  const headers = { 'x-drop-session': session, 'x-drop-path': base64Url(relative) };
  if (file.size === 0) {
    await invoke('stage_dropped_chunk', new Uint8Array(0), { headers: { ...headers, 'x-drop-offset': '0' } });
    return;
  }
  for (let offset = 0; offset < file.size; offset += CHUNK) {
    const bytes = new Uint8Array(await file.slice(offset, offset + CHUNK).arrayBuffer());
    await invoke('stage_dropped_chunk', bytes, { headers: { ...headers, 'x-drop-offset': String(offset) } });
    onBytes(bytes.length);
  }
}

/** Total size of a dropped entry tree (files only). */
async function stageEntry(
  session: string,
  entry: FileSystemEntry,
  relative: string,
  onBytes: (n: number) => void
): Promise<number> {
  if (entry.isFile) {
    const file = await fileOf(entry as FileSystemFileEntry);
    await stageFile(session, relative, file, onBytes);
    return file.size;
  }
  await invoke('stage_dropped_dir', { session, relative });
  let total = 0;
  for (const child of await readAll(entry as FileSystemDirectoryEntry)) {
    total += await stageEntry(session, child, `${relative}/${child.name}`, onBytes);
  }
  return total;
}

/**
 * Capture the dropped items. Must be called synchronously inside the drop
 * handler: the DataTransfer is emptied once the event returns.
 */
export function captureDrop(dt: DataTransfer): FileSystemEntry[] {
  return Array.from(dt.items)
    .filter((i) => i.kind === 'file')
    .map((i) => i.webkitGetAsEntry())
    .filter((e): e is FileSystemEntry => !!e);
}

/** Stage the captured items and return their local copies. */
export async function stageDrop(
  entries: FileSystemEntry[],
  onProgress?: (bytesStaged: number) => void
): Promise<StagedItem[]> {
  const session = crypto.randomUUID();
  let staged = 0;
  const onBytes = (n: number) => {
    staged += n;
    onProgress?.(staged);
  };
  const items: StagedItem[] = [];
  for (const entry of entries) {
    const size = await stageEntry(session, entry, entry.name, onBytes);
    const path = await invoke<string>('staged_drop_path', { session, relative: entry.name });
    items.push({ name: entry.name, path, size });
  }
  return items;
}
