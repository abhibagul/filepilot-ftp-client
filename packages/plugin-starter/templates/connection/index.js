// @ts-check
// My plugin: a FilePilot plugin.
// A connection type: its files show in FilePilot's file pane like a server's (New connection → My plugin).
// This one keeps them in memory; put your service's calls (an API, a socket) where the comments say.
// FilePilot reloads it every time you save this file.

/** @type {Map<string, Uint8Array | null>} path → content, null for a folder */
const disk = new Map([
  ['/', null],
  ['/hello.txt', new TextEncoder().encode('Hello from my connection type\n')],
]);
const parent = (/** @type {string} */ p) => p.replace(/\/[^/]+$/, '') || '/';
const entry = (/** @type {string} */ path) => {
  const data = disk.get(path);
  if (data === undefined) throw new Error(`No such file: ${path}`);
  return {
    name: path.split('/').pop() || '/',
    path,
    entry_type: /** @type {'file' | 'directory'} */ (data === null ? 'directory' : 'file'),
    size: data === null ? null : data.length,
    modified: new Date().toISOString(),
  };
};

FilePilotAPI.registerProtocol('myfs', {
  // config: what the person filled in for the connection (host, user, options…). Sign in to your service here.
  connect: async () => ({ capabilities: { can_rename: true } }),
  // The files and folders in a folder.
  listDir: async (path) => [...disk.keys()].filter((p) => p !== '/' && parent(p) === path).sort().map(entry),
  stat: async (path) => entry(path),
  mkdir: async (path) => void disk.set(path, null),
  rmdir: async (path) => {
    for (const p of [...disk.keys()]) if (p === path || p.startsWith(`${path}/`)) disk.delete(p);
  },
  deleteFile: async (path) => void disk.delete(path),
  rename: async (from, to) => {
    disk.set(to, /** @type {Uint8Array | null} */ (disk.get(from)));
    disk.delete(from);
  },
  // Downloads: send the file in parts (onChunk), then onEnd; onError if it fails.
  readFile: async (path, offset, onChunk, onEnd, onError) => {
    const data = disk.get(path);
    if (!data) return onError(new Error(`No such file: ${path}`));
    for (let i = offset; i < data.length; i += 64 * 1024) await onChunk(data.slice(i, i + 64 * 1024));
    onEnd();
  },
  // Uploads: the parts arrive in writeChunk, writeEnd when all are there.
  writeFileStart: async (path) => {
    /** @type {Uint8Array[]} */
    const parts = [];
    return {
      writeChunk: (chunk) => void parts.push(chunk),
      writeEnd: () => {
        const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let at = 0;
        for (const p of parts) {
          all.set(p, at);
          at += p.length;
        }
        disk.set(path, all);
      },
    };
  },
});
