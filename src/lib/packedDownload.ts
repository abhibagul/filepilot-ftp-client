/**
 * "Download packed": a server folder of many small files arrives much faster
 * as one archive. The server packs it, the transfer panel downloads the one
 * file (progress, pause, resume), and it is unpacked here; both temporary
 * copies are removed. SSH (SFTP) servers only.
 */
import { invoke } from '@tauri-apps/api/core';
import { tempDir, join } from '@tauri-apps/api/path';
import * as api from './tauri-api';
import { waitForTransfer } from '../stores/transferStore';
import { useToastStore } from '../stores/toastStore';
import { useModalStore } from '../stores/modalStore';
import { useFileSystemStore } from '../stores/fileSystemStore';
import { formatBytes } from './formatters';

interface Packed {
  archive: string;
  bytes: number;
  warning: string | null;
}

interface Unpacked {
  files: number;
  renamed: [string, string][];
  links_skipped: number;
}

/** Download the server folder `folder` into this computer's folder `localDir`. */
export async function downloadPacked(connectionId: string, folder: { name: string; path: string }, localDir: string): Promise<void> {
  const toast = useToastStore.getState();
  const fs = useFileSystemStore.getState();
  if (fs.localEntries.some((e) => e.name.toLowerCase() === folder.name.toLowerCase())) {
    const ok = await useModalStore
      .getState()
      .confirm('Folder already here', `“${folder.name}” is already in ${localDir}. Unpack into it, replacing files with the same names?`, { confirmLabel: 'Unpack into it' });
    if (!ok) return;
  }

  const packing = toast.addToast(`Packing “${folder.name}” on the server…`, 'info', 120000);
  let packed: Packed;
  try {
    packed = await invoke<Packed>('pack_remote', { connectionId, folder: folder.path });
  } catch (err) {
    toast.removeToast(packing);
    toast.addToast(`Could not pack “${folder.name}”: ${err}`, 'error', 8000);
    return;
  }
  toast.removeToast(packing);
  if (packed.warning) toast.addToast(packed.warning, 'warning', 8000);

  const local = await join(await tempDir(), `filepilot-pack-${Date.now()}-${packed.archive.split('/').pop()}`);
  const cleanup = async () => {
    await invoke('cleanup_pack', { connectionId, archive: packed.archive }).catch(() => {});
    await api.deleteEntry('local', local, false).catch(() => {});
  };

  let id: string;
  try {
    id = await api.migrateFolders(connectionId, packed.archive, null, local, false);
  } catch (err) {
    await cleanup();
    toast.addToast(`Could not download “${folder.name}”: ${err}`, 'error', 8000);
    return;
  }
  toast.addToast(`Downloading “${folder.name}” as one file (${formatBytes(packed.bytes)})…`, 'info', 4000);

  const t = await waitForTransfer(id);
  try {
    if (t.status !== 'completed') {
      if (t.status !== 'cancelled') toast.addToast(`Downloading “${folder.name}” failed: ${t.error ?? t.status}`, 'error', 8000);
      return;
    }
    const r = await invoke<Unpacked>('unpack_packed', { archive: local, destDir: localDir });
    const notes = [
      r.renamed.length ? `${r.renamed.length} renamed to suit this computer (${r.renamed[0][0]} → ${r.renamed[0][1]})` : '',
      r.links_skipped ? `${r.links_skipped} link${r.links_skipped === 1 ? '' : 's'} left out` : '',
    ].filter(Boolean);
    toast.addToast(`Downloaded “${folder.name}”: ${r.files.toLocaleString()} file${r.files === 1 ? '' : 's'}${notes.length ? `; ${notes.join('; ')}` : ''}.`, 'success', 8000);
    await useFileSystemStore.getState().refreshPlace('local').catch(() => {});
  } catch (err) {
    toast.addToast(`Could not unpack “${folder.name}”: ${err}`, 'error', 10000);
  } finally {
    await cleanup();
  }
}
