// In-memory mock database of files
const initialDb = () => ({
  "/": [
    { name: "credentials.json", path: "/credentials.json", entry_type: "file", size: 94, modified: new Date().toISOString(), permissions: "rw-r--r--", owner: "vault" },
    { name: "production_keys.txt", path: "/production_keys.txt", entry_type: "file", size: 24, modified: new Date().toISOString(), permissions: "r--------", owner: "admin" },
    { name: "backups", path: "/backups", entry_type: "directory", modified: new Date().toISOString(), permissions: "rwxr-xr-x", owner: "system" }
  ],
  "/backups": [
    { name: "db_dump.sql", path: "/backups/db_dump.sql", entry_type: "file", size: 450, modified: new Date().toISOString(), permissions: "rw-r-----", owner: "postgres" }
  ]
});
let mockDb = initialDb();

// Raw file contents dictionary
const initialContents = () => ({
  "/credentials.json": JSON.stringify({ database: "production", port: 5432, username: "db_admin" }, null, 2),
  "/production_keys.txt": "super-secret-vault-key-123",
  "/backups/db_dump.sql": "CREATE TABLE users (id SERIAL PRIMARY KEY, username VARCHAR(50));\nINSERT INTO users VALUES (1, 'alice');"
});
let mockFileContents = initialContents();

// Register custom protocol
FilePilotAPI.registerProtocol("mockvault", {
  connect: async (config) => {
    FilePilotAPI.log("info", "MockVault connecting to host: " + config.host);
    
    // Fetch user settings dynamically from the app database
    const endpoint = await FilePilotAPI.getSetting("endpoint") || "https://vault.mock.internal";
    const token = await FilePilotAPI.getSetting("mock_token") || "hvs.dummy_vault_token";
    
    FilePilotAPI.log("info", `MockVault initialized. Endpoint: ${endpoint}, Token: ${token.substring(0, 7)}...`);
    
    // Return capabilities to the backend
    return {
      capabilities: {
        can_resume: false,
        can_rename: true,
        can_chmod: false,
        can_symlink: false,
        can_set_modified: false,
        can_server_side_copy: false
      }
    };
  },
  
  disconnect: async () => {
    FilePilotAPI.log("info", "MockVault disconnected.");
  },
  
  listDir: async (path) => {
    FilePilotAPI.log("info", "MockVault listDir: " + path);
    // Standardize path slashes
    const normalized = path.replace(/\/$/, "");
    const key = normalized === "" ? "/" : normalized;
    const entries = mockDb[key];
    if (!entries) {
      throw new Error(`Directory not found: ${path}`);
    }
    return entries;
  },
  
  mkdir: async (path, recursive) => {
    FilePilotAPI.log("info", `MockVault mkdir: ${path} (recursive=${recursive})`);
    const normalized = path.replace(/\/$/, "");
    if (mockDb[normalized]) {
      return; // Already exists
    }
    
    // Find parent directory
    const parts = normalized.split("/");
    const name = parts.pop();
    const parentPath = parts.join("/") || "/";
    
    if (!mockDb[parentPath]) {
      if (recursive) {
        // Recursive create parents (mock)
        mockDb[parentPath] = [];
      } else {
        throw new Error(`Parent directory does not exist: ${parentPath}`);
      }
    }
    
    // Register the directory in database
    mockDb[normalized] = [];
    mockDb[parentPath].push({
      name: name,
      path: normalized,
      entry_type: "directory",
      modified: new Date().toISOString(),
      permissions: "rwxr-xr-x",
      owner: "vault"
    });
  },
  
  stat: async (path) => {
    FilePilotAPI.log("info", "MockVault stat: " + path);
    const normalized = path.replace(/\/$/, "");
    
    if (normalized === "" || normalized === "/") {
      return { name: "/", path: "/", entry_type: "directory", modified: new Date().toISOString() };
    }
    
    const parts = normalized.split("/");
    const name = parts.pop();
    const parentPath = parts.join("/") || "/";
    const entries = mockDb[parentPath] || [];
    
    const entry = entries.find(e => e.path === normalized);
    if (!entry) {
      throw new Error(`Entry not found: ${path}`);
    }
    return entry;
  },
  
  deleteFile: async (path) => {
    FilePilotAPI.log("info", "MockVault deleteFile: " + path);
    const parts = path.split("/");
    const name = parts.pop();
    const parentPath = parts.join("/") || "/";
    
    if (mockDb[parentPath]) {
      mockDb[parentPath] = mockDb[parentPath].filter(e => e.path !== path);
    }
    delete mockFileContents[path];
  },
  
  rename: async (from, to) => {
    FilePilotAPI.log("info", `MockVault rename: ${from} -> ${to}`);
    // Simple rename implementation
    const content = mockFileContents[from];
    if (content !== undefined) {
      mockFileContents[to] = content;
      delete mockFileContents[from];
    }
    
    const fromParts = from.split("/");
    const fromName = fromParts.pop();
    const fromParent = fromParts.join("/") || "/";
    
    const toParts = to.split("/");
    const toName = toParts.pop();
    const toParent = toParts.join("/") || "/";
    
    if (mockDb[fromParent]) {
      const entryIdx = mockDb[fromParent].findIndex(e => e.path === from);
      if (entryIdx !== -1) {
        const entry = mockDb[fromParent][entryIdx];
        entry.name = toName;
        entry.path = to;
        
        // Move directory in mockDB if it's a directory
        if (entry.entry_type === "directory") {
          mockDb[to] = mockDb[from];
          delete mockDb[from];
        }
        
        if (fromParent !== toParent) {
          mockDb[fromParent].splice(entryIdx, 1);
          if (!mockDb[toParent]) mockDb[toParent] = [];
          mockDb[toParent].push(entry);
        }
      }
    }
  },
  
  readFile: (path, offset, onChunk, onEnd, onError) => {
    FilePilotAPI.log("info", `MockVault readFile: ${path} (offset=${offset})`);
    const content = mockFileContents[path];
    if (content === undefined) {
      onError(new Error("File not found: " + path));
      return;
    }
    
    try {
      const bytes = new TextEncoder().encode(content);
      const slice = bytes.slice(offset);
      // Emit the single chunk representing the file content
      onChunk(slice);
      onEnd();
    } catch (e) {
      onError(e);
    }
  },
  
  writeFileStart: async (path, offset, totalSize) => {
    FilePilotAPI.log("info", `MockVault writeFileStart: ${path} (offset=${offset}, size=${totalSize})`);
    
    let bufferChunks = [];
    return {
      writeChunk: async (bytes) => {
        bufferChunks.push(bytes);
      },
      writeEnd: async () => {
        // Concatenate all chunks
        let totalLen = bufferChunks.reduce((acc, curr) => acc + curr.length, 0);
        let combined = new Uint8Array(totalLen);
        let pos = 0;
        for (let chunk of bufferChunks) {
          combined.set(chunk, pos);
          pos += chunk.length;
        }
        
        const finalContent = new TextDecoder().decode(combined);
        mockFileContents[path] = finalContent;
        
        // Register the file in parent directory if not present
        const parts = path.split("/");
        const name = parts.pop();
        const parentPath = parts.join("/") || "/";
        
        if (!mockDb[parentPath]) {
          mockDb[parentPath] = [];
        }
        
        const existing = mockDb[parentPath].find(e => e.path === path);
        if (!existing) {
          mockDb[parentPath].push({
            name: name,
            path: path,
            entry_type: "file",
            size: totalLen,
            modified: new Date().toISOString(),
            permissions: "rw-r--r--",
            owner: "vault"
          });
        } else {
          existing.size = totalLen;
          existing.modified = new Date().toISOString();
        }
        FilePilotAPI.log("info", `MockVault writeFileComplete: ${path} (${totalLen} bytes saved)`);
      }
    };
  }
});

// Register custom sidebar panel.
// render() returns HTML (scripts are removed); buttons with data-action call
// onAction(action, values), and the panel is drawn again afterwards.
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

FilePilotAPI.registerPanel("vault-stats", {
  title: "Mock Vault Stats",
  icon: "Shield",
  render: async () => {
    const endpoint = (await FilePilotAPI.getSetting("endpoint")) || "https://vault.mock.internal";
    const fileCount = Object.keys(mockFileContents).length;
    const dirCount = Object.keys(mockDb).length;
    return `
      <style>
        .wrap { padding: 16px; display: flex; flex-direction: column; gap: 16px; }
        .hero { background: linear-gradient(135deg, #1e293b, #0f172a); color: white; padding: 16px; border-radius: 12px; }
        .hero h4 { margin: 0 0 4px; font-size: 11px; text-transform: uppercase; letter-spacing: .05em; color: #94a3b8; }
        .hero h3 { margin: 0; font-size: 18px; display: flex; align-items: center; gap: 6px; }
        .dot { width: 8px; height: 8px; background: #10b981; border-radius: 50%; display: inline-block; }
        .endpoint { margin: 8px 0 0; font: 11px monospace; color: #cbd5e1; word-break: break-all; }
        .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
        .stat { background: #f8fafc; border: 1px solid #e2e8f0; padding: 12px; border-radius: 10px; text-align: center; }
        .stat b { font-size: 20px; display: block; color: #0f172a; }
        .stat span { font-size: 9px; font-weight: bold; color: #64748b; text-transform: uppercase; }
        .note { background: #f1f5f9; border-radius: 8px; padding: 10px; font-size: 11px; color: #475569; }
        .danger { width: 100%; border: none; background: #ef4444; color: white; padding: 8px; border-radius: 6px; font-size: 11px; font-weight: bold; }
        .danger:hover { background: #dc2626; }
      </style>
      <div class="wrap">
        <div class="hero">
          <h4>Active extension</h4>
          <h3><span>Mock Vault Server</span><span class="dot"></span></h3>
          <p class="endpoint">${escapeHtml(endpoint)}</p>
        </div>
        <div class="grid">
          <div class="stat"><b>${fileCount}</b><span>Files</span></div>
          <div class="stat"><b>${dirCount}</b><span>Directories</span></div>
        </div>
        <div class="note"><strong>Vault database:</strong> changes are kept in memory while the app runs. Files can be created, uploaded, renamed or deleted.</div>
        <button class="danger" data-action="reset">Reset vault database</button>
      </div>`;
  },
  onAction: async (action) => {
    if (action === "reset") {
      mockDb = initialDb();
      mockFileContents = initialContents();
      FilePilotAPI.log("info", "MockVault database reset to default.");
      await FilePilotAPI.notify("Vault reset", "The mock database was restored.");
    }
  }
});
