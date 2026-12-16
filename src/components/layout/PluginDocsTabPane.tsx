import { useState } from 'react';
import { HelpCircle, BookOpen, FileJson, Settings, ShieldAlert, Cpu, Terminal, Layers, Code, Bug } from 'lucide-react';

type DocTab = 'quick-start' | 'lifecycle' | 'manifest' | 'protocols' | 'settings' | 'panels' | 'security' | 'boilerplate' | 'debugging';

export function PluginDocsTabPane() {
  const [activeSubTab, setActiveSubTab] = useState<DocTab>('quick-start');

  const menuItems = [
    { id: 'quick-start', label: '1. Quick Start Guide', icon: BookOpen },
    { id: 'lifecycle', label: '2. Plugin Lifecycle', icon: Layers },
    { id: 'manifest', label: '3. Manifest Specification', icon: FileJson },
    { id: 'protocols', label: '4. Protocols API Reference', icon: Terminal },
    { id: 'settings', label: '5. Settings & Encryption', icon: Settings },
    { id: 'panels', label: '6. Custom Dashboards & UI', icon: Cpu },
    { id: 'security', label: '7. Sandbox & Security', icon: ShieldAlert },
    { id: 'boilerplate', label: '8. Full Boilerplate Script', icon: Code },
    { id: 'debugging', label: '9. Debugging & Inspector', icon: Bug },
  ] as const;

  return (
    <div className="flex-1 flex flex-col bg-surface-0 overflow-hidden text-left animate-scale-in text-text-primary">
      {/* Portal Header */}
      <div className="px-6 py-4 border-b border-border bg-surface-1 flex items-center justify-between shrink-0 shadow-sm">
        <div className="flex items-center gap-2.5">
          <HelpCircle size={20} className="text-[#00b857] animate-pulse" />
          <div>
            <h3 className="text-sm font-extrabold text-text-primary uppercase tracking-wider">
              Developer Portal
            </h3>
            <p className="text-[11px] text-text-muted">FilePilot Plugin & Extension Architecture Documentation</p>
          </div>
        </div>
      </div>

      {/* Split Pane */}
      <div className="flex-1 flex overflow-hidden">
        {/* Navigation Sidebar */}
        <div className="w-64 border-r border-border bg-surface-1 flex flex-col p-4 shrink-0 overflow-y-auto space-y-1.5">
          <span className="text-[11px] font-bold uppercase tracking-wider text-text-muted px-3.5 mb-2 block">
            Table of Contents
          </span>
          {menuItems.map((item) => {
            const Icon = item.icon;
            const active = activeSubTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActiveSubTab(item.id)}
                className={`flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-left border-none transition-all duration-150 cursor-pointer ${
                  active
                    ? 'bg-[#00b857] text-white shadow-md shadow-[#00b857]/10 font-bold scale-[1.02]'
                    : 'bg-transparent text-text-secondary hover:bg-surface-hover hover:text-text-primary'
                }`}
              >
                <Icon size={14} className={active ? 'text-white' : 'text-text-muted'} />
                <span className="text-[11px] font-medium">{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Content Viewer */}
        <div className="flex-1 overflow-y-auto bg-surface-0 p-8 md:p-10 scrollbar-thin scrollbar-thumb-border">
          <div className="max-w-3xl space-y-8">

            {/* 1. QUICK START */}
            {activeSubTab === 'quick-start' && (
              <div className="space-y-6">
                <div className="space-y-2">
                  <h2 className="text-xl font-black text-text-primary">Extending FilePilot</h2>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    Plugins add connection types (for example a company's own storage API), settings and sidebar panels, written in plain JavaScript. Each plugin runs isolated from the rest of FilePilot and can only use what its manifest declares (see Security Sandbox).
                  </p>
                </div>

                <div className="bg-surface-3 border border-border/80 p-5 rounded-2xl shadow-sm space-y-3">
                  <h3 className="text-xs font-bold text-slate-950 uppercase tracking-wider">Scaffolding a Minimal Plugin</h3>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    A basic plugin directory consists of two files:
                  </p>
                  <pre className="p-4 bg-surface-2 text-[11px] font-mono text-text-primary rounded-xl overflow-x-auto leading-relaxed">
{`my-plugin/
├── manifest.json   # Configures settings inputs, UI panels, and protocol schemes
└── index.js        # Executable logic calling the FilePilot SDK`}
                  </pre>
                </div>

                <div className="p-4 bg-[#e6f8ee] border border-[#a3e9c5] rounded-xl space-y-1">
                  <h4 className="text-xs font-bold text-text-primary uppercase">💡 Developer Quicktip</h4>
                  <p className="text-xs text-text-primary leading-relaxed">
                    Start from the complete example in <b>8. Full Boilerplate Script</b>: copy it into a folder with a <code className="bg-surface-1 border border-border px-1 py-0.5 rounded font-mono font-bold">manifest.json</code>, then install that folder from Settings → Plugins.
                  </p>
                </div>
              </div>
            )}

            {/* 2. LIFECYCLE */}
            {activeSubTab === 'lifecycle' && (
              <div className="space-y-6">
                <div className="space-y-2">
                  <h2 className="text-xl font-black text-text-primary">Plugin Execution Lifecycle</h2>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    Understanding the state lifecycle is critical for managing connections, files, and state updates:
                  </p>
                </div>

                <div className="space-y-4">
                  <div className="border-l-2 border-[#00b857] pl-4 space-y-1">
                    <span className="font-bold text-xs text-slate-950">1. Installation</span>
                    <p className="text-xs text-text-secondary leading-normal">
                      The user selects a plugin directory. The backend unzips/copies it into the secure local storage directory at:
                      <code className="block bg-surface-2 p-2 rounded font-mono text-[11px] mt-1 text-text-primary">C:\\Users\\&lt;username&gt;\\.gemini\\antigravity-ide\\plugins\\&lt;plugin-id&gt;</code>
                    </p>
                  </div>

                  <div className="border-l-2 border-border pl-4 space-y-1">
                    <span className="font-bold text-xs text-slate-950">2. Startup Initialization</span>
                    <p className="text-xs text-text-secondary leading-normal">
                      On application boot, FilePilot reads all `manifest.json` parameters, injects settings fields, and loads entry scripts into the frontend JS Sandbox.
                    </p>
                  </div>

                  <div className="border-l-2 border-border pl-4 space-y-1">
                    <span className="font-bold text-xs text-slate-950">3. Operation Routing</span>
                    <p className="text-xs text-text-secondary leading-normal">
                      When the user connects via a custom protocol (e.g. `mockvault://`), transfer requests from the core Rust scheduler are serialized and passed through the Tauri bridge to your plugin callbacks.
                    </p>
                  </div>

                  <div className="border-l-2 border-red-300 pl-4 space-y-1">
                    <span className="font-bold text-xs text-slate-950">4. Disabling & Uninstallation</span>
                    <p className="text-xs text-text-secondary leading-normal">
                      When toggled off or deleted, protocol handlers are unregistered, dynamic UI tabs are closed, and directories are removed.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* 3. MANIFEST SPECIFICATION */}
            {activeSubTab === 'manifest' && (
              <div className="space-y-6">
                <div className="space-y-2">
                  <h2 className="text-xl font-black text-text-primary">manifest.json Specification</h2>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    The manifest file defines the properties, input fields, custom UI panels, and protocol schemes:
                  </p>
                </div>

                <table className="w-100 text-xs text-text-secondary border-collapse bg-surface-3 rounded-xl overflow-hidden border border-border">
                  <thead>
                    <tr className="bg-surface-0 border-b border-border">
                      <th className="px-4 py-2 text-left font-bold text-text-primary">Property</th>
                      <th className="px-4 py-2 text-left font-bold text-text-primary">Type</th>
                      <th className="px-4 py-2 text-left font-bold text-text-primary">Description</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-b border-border">
                      <td className="px-4 py-2.5 font-mono text-[#00b857] font-bold">id</td>
                      <td className="px-4 py-2.5 text-text-secondary font-mono">string</td>
                      <td className="px-4 py-2.5">Unique ID. Namespace keys and folder structures.</td>
                    </tr>
                    <tr className="border-b border-border">
                      <td className="px-4 py-2.5 font-mono text-[#00b857] font-bold">name</td>
                      <td className="px-4 py-2.5 text-text-secondary font-mono">string</td>
                      <td className="px-4 py-2.5">Human readable name shown in UI settings lists.</td>
                    </tr>
                    <tr className="border-b border-border">
                      <td className="px-4 py-2.5 font-mono text-[#00b857] font-bold">entry</td>
                      <td className="px-4 py-2.5 text-text-secondary font-mono">string</td>
                      <td className="px-4 py-2.5">Target script entry source path (e.g. `"index.js"`).</td>
                    </tr>
                    <tr className="border-b border-border">
                      <td className="px-4 py-2.5 font-mono text-[#00b857] font-bold">protocol</td>
                      <td className="px-4 py-2.5 text-text-secondary font-mono">object</td>
                      <td className="px-4 py-2.5">Registers a custom connection protocol scheme.</td>
                    </tr>
                    <tr className="border-b border-border">
                      <td className="px-4 py-2.5 font-mono text-[#00b857] font-bold">settings</td>
                      <td className="px-4 py-2.5 text-text-secondary font-mono">array</td>
                      <td className="px-4 py-2.5">Exposed input parameters (e.g. passwords, endpoints).</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}

            {/* 4. PROTOCOLS API REFERENCE */}
            {activeSubTab === 'protocols' && (
              <div className="space-y-6">
                <div className="space-y-2">
                  <h2 className="text-xl font-black text-text-primary">Custom Protocols API Reference</h2>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    Custom protocols route operations through JavaScript. Register yours using:
                    <code className="block mt-2 bg-surface-2 p-2 rounded font-mono text-xs text-text-primary">FilePilotAPI.registerProtocol(scheme, handlers)</code>
                  </p>
                </div>

                <div className="space-y-6">
                  <div className="bg-surface-3 border border-border/80 p-5 rounded-2xl space-y-3">
                    <h3 className="text-xs font-bold text-slate-950 uppercase tracking-wider">Methods Specification</h3>
                    
                    <div className="space-y-4">
                      <div>
                        <span className="font-mono text-xs font-bold text-[#00b857]">connect(config)</span>
                        <p className="text-[11px] text-text-secondary mt-1">
                          Receives the profile config parameters. Must return the protocol's transfer capabilities:
                        </p>
                        <pre className="p-3 bg-surface-2 font-mono text-[11px] text-text-primary rounded-xl mt-1.5 overflow-x-auto leading-relaxed">
{`connect: async (config) => {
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
}`}
                        </pre>
                      </div>

                      <div className="border-t border-border pt-3">
                        <span className="font-mono text-xs font-bold text-[#00b857]">listDir(path)</span>
                        <p className="text-[11px] text-text-secondary mt-1">
                          Returns directory metadata and child objects list. Return objects must match `RemoteEntry` structure:
                        </p>
                        <pre className="p-3 bg-surface-2 font-mono text-[11px] text-text-primary rounded-xl mt-1.5 overflow-x-auto leading-relaxed">
{`listDir: async (path) => {
  return [
    {
      name: "credentials.json",
      path: "/credentials.json",
      entry_type: "file", // "file" | "directory" | "symlink"
      size: 104,
      modified: new Date().toISOString(),
      permissions: "rw-r--r--", // optional
      owner: "vault" // optional
    }
  ];
}`}
                        </pre>
                      </div>

                      <div className="border-t border-border pt-3">
                        <span className="font-mono text-xs font-bold text-[#00b857]">readFile(path, offset, onChunk, onEnd, onError)</span>
                        <p className="text-[11px] text-text-secondary mt-1">
                          Streams binary content to the client download engine. Use `onChunk(Uint8Array)` to push blocks. Call `onEnd()` once done, or `onError(Error)` on failures.
                        </p>
                        <pre className="p-3 bg-surface-2 font-mono text-[11px] text-text-primary rounded-xl mt-1.5 overflow-x-auto leading-relaxed">
{`readFile: (path, offset, onChunk, onEnd, onError) => {
  try {
    const rawBytes = new TextEncoder().encode("Hello World Content");
    onChunk(rawBytes.slice(offset));
    onEnd();
  } catch(e) {
    onError(e);
  }
}`}
                        </pre>
                      </div>

                      <div className="border-t border-border pt-3">
                        <span className="font-mono text-xs font-bold text-[#00b857]">writeFileStart(path, offset, totalSize)</span>
                        <p className="text-[11px] text-text-secondary mt-1">
                          Returns a session handler object implementing stream write hooks for uploading files:
                        </p>
                        <pre className="p-3 bg-surface-2 font-mono text-[11px] text-text-primary rounded-xl mt-1.5 overflow-x-auto leading-relaxed">
{`writeFileStart: async (path, offset, totalSize) => {
  let accumulated = [];
  return {
    writeChunk: async (bytes) => {
      accumulated.push(bytes); // Receives Uint8Array
    },
    writeEnd: async () => {
      // Stream is finished. Save file array buffer...
      FilePilotAPI.log("info", "Upload finished.");
    }
  };
}`}
                        </pre>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 5. SETTINGS & ENCRYPTION */}
            {activeSubTab === 'settings' && (
              <div className="space-y-6">
                <div className="space-y-2">
                  <h2 className="text-xl font-black text-text-primary">Custom Settings & E2EE Storage</h2>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    Custom configuration settings are automatically encrypted using application master keys and written to database tables.
                  </p>
                </div>

                <div className="bg-surface-3 border border-border/80 p-5 rounded-2xl space-y-3">
                  <h3 className="text-xs font-bold text-slate-950 uppercase tracking-wider">Accessing Configuration Parameters</h3>
                  <p className="text-xs text-text-secondary">
                    Use namespaced APIs to get and save configuration secrets:
                  </p>
                  <pre className="p-4 bg-surface-2 text-[11px] font-mono text-text-primary rounded-xl overflow-x-auto leading-relaxed">
{`// Read custom setting
const url = await FilePilotAPI.getSetting("endpoint_url");

// Save programmatically
await FilePilotAPI.saveSetting("endpoint_url", "https://newapi.internal");`}
                  </pre>
                </div>

                <div className="p-4 bg-blue-50 border border-blue-200 rounded-xl space-y-1">
                  <h4 className="text-xs font-bold text-blue-800 uppercase">🔒 Automatic Namespacing</h4>
                  <p className="text-[11px] text-blue-700 leading-normal">
                    To prevent collisions, the database prefixes your keys under the hood using <code>plugin:&lt;pluginId&gt;:&lt;key&gt;</code>. Inside your javascript code, you only need to use the simple relative key name (e.g. <code>endpoint_url</code>).
                  </p>
                </div>
              </div>
            )}

            {/* 6. CUSTOM DASHBOARDS & UI */}
            {activeSubTab === 'panels' && (
              <div className="space-y-6">
                <div className="space-y-2">
                  <h2 className="text-xl font-black text-text-primary">Sidebar Custom Panels & UI</h2>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    A panel is listed in the sidebar and opens as a tab. Declare it under <code>panels</code> in <code>manifest.json</code>, then register it with a <code>render()</code> function that returns HTML. Buttons with a <code>data-action</code> attribute call <code>onAction(action, values)</code>, where <code>values</code> holds every input, select and textarea that has a <code>name</code>. The panel is drawn again after <code>onAction</code> unless it returns <code>false</code>.
                  </p>
                </div>

                <div className="bg-surface-3 border border-border/80 p-5 rounded-2xl space-y-3">
                  <h3 className="text-xs font-bold text-slate-950 uppercase tracking-wider">Panel API</h3>
                  <pre className="p-4 bg-surface-2 text-[11px] font-mono text-text-primary rounded-xl overflow-x-auto leading-relaxed">
{`let count = 0;

FilePilotAPI.registerPanel("stats-panel", {   // id listed in manifest.json "panels"
  title: "Vault Stats Overview",
  icon: "Shield",
  render: async () => \`
    <style>
      .box { padding: 16px; font-family: sans-serif; }
      .num { font-size: 20px; font-weight: bold; }
    </style>
    <div class="box">
      <div>Clicks: <span class="num">\${count}</span></div>
      <input name="note" placeholder="A note">
      <button data-action="add">Add one</button>
    </div>\`,
  onAction: async (action, values) => {
    if (action === "add") count++;
    FilePilotAPI.log("info", "Note: " + values.note);
    // return false to skip redrawing
  }
});

// Redraw from elsewhere, e.g. after a background refresh:
FilePilotAPI.refreshPanel("stats-panel");`}
                  </pre>
                </div>

                <div className="space-y-3">
                  <h3 className="text-sm font-bold text-slate-950 uppercase tracking-wider font-extrabold">What panel HTML may contain</h3>
                  <ul className="list-disc pl-5 text-xs text-text-secondary space-y-2">
                    <li>
                      <b>No scripts.</b> <code>&lt;script&gt;</code>, <code>onclick=</code> and other event attributes, frames, forms and embedded objects are removed before the HTML is shown. Use <code>data-action</code> buttons instead.
                    </li>
                    <li>
                      <b>Styles stay inside the panel.</b> A <code>&lt;style&gt;</code> block or <code>style=""</code> attributes only affect your panel, and the app's styles do not leak in.
                    </li>
                    <li>
                      <b>Links</b> to <code>https://</code> pages open in the user's browser.
                    </li>
                    <li>
                      <b>Escape what you insert.</b> Text from files or servers should be HTML-escaped before you put it in the template.
                    </li>
                  </ul>
                </div>
              </div>
            )}

            {/* 7. SECURITY & SANDBOX */}
            {activeSubTab === 'security' && (
              <div className="space-y-6">
                <div className="space-y-2">
                  <h2 className="text-xl font-black text-text-primary">Security Sandbox & Permissions</h2>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    Each plugin runs in its own Web Worker, isolated from the FilePilot window. It cannot see saved connections, passwords, other plugins, local files or the app's internals. Everything it does goes through <code>FilePilotAPI</code>, and FilePilot checks each call against the plugin's manifest.
                  </p>
                </div>

                <div className="bg-red-50 border border-red-200 p-5 rounded-2xl space-y-3">
                  <h4 className="text-xs font-bold text-red-800 uppercase tracking-wider">🔒 Not available to plugins</h4>
                  <ul className="list-disc pl-5 text-xs text-red-700 space-y-2">
                    <li><b>The app window and its data:</b> no <code>window</code>, <code>document</code>, <code>localStorage</code> or Tauri bridge.</li>
                    <li><b>Other connections:</b> a plugin only receives the requests for the connection type it registered.</li>
                    <li><b>Undeclared features:</b> a connection type or panel not listed in <code>manifest.json</code> is ignored.</li>
                    <li><b>The internet</b>, unless the manifest asks for the <code>"network"</code> permission: <code>fetch</code>, <code>XMLHttpRequest</code> and <code>WebSocket</code> are removed.</li>
                  </ul>
                </div>

                <div className="bg-surface-3 border border-border/80 p-5 rounded-2xl space-y-3">
                  <h3 className="text-xs font-bold text-slate-950 uppercase tracking-wider">Asking for internet access</h3>
                  <pre className="p-4 bg-surface-2 text-[11px] font-mono text-text-primary rounded-xl overflow-x-auto leading-relaxed">
{`// manifest.json
{
  "id": "com.example.myplugin",
  "permissions": ["network"],
  ...
}`}
                  </pre>
                  <p className="text-[11px] text-text-secondary leading-relaxed">
                    Users see the permissions before installing. A catalogue entry must list the same permissions, or FilePilot refuses the download.
                  </p>
                </div>

                <div className="space-y-3">
                  <h3 className="text-sm font-bold text-slate-950 uppercase tracking-wider font-extrabold">The whole SDK</h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {[
                      ['registerProtocol(scheme, handler)', 'Provide the connection type declared under "protocol".'],
                      ['registerPanel(id, { title, icon, render, onAction })', 'Provide a panel declared under "panels".'],
                      ['refreshPanel(id)', 'Draw a panel again.'],
                      ['registerSetting(key, { label, type, default })', 'Add a field to the plugin\'s settings.'],
                      ['getSetting(key) / saveSetting(key, value)', 'Read and write this plugin\'s own settings.'],
                      ['notify(title, body)', 'Show a notification in FilePilot.'],
                      ['log(level, message)', 'Write to the developer console ("info", "warn", "error").'],
                    ].map(([sig, text]) => (
                      <div key={sig} className="bg-surface-3 border border-border/80 p-4 rounded-xl space-y-1">
                        <span className="font-mono text-xs font-bold text-[#00b857]">FilePilotAPI.{sig}</span>
                        <p className="text-[11px] text-text-secondary">{text}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}


            {/* 8. FULL BOILERPLATE SCRIPT */}
            {activeSubTab === 'boilerplate' && (
              <div className="space-y-6">
                <div className="space-y-2">
                  <h2 className="text-xl font-black text-text-primary">Plugin Boilerplate Template</h2>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    This is a complete, ready-to-run skeleton implementation of a custom extension. You can copy and paste this code directly into your `index.js` file:
                  </p>
                </div>

                <div className="bg-surface-3 border border-border/80 rounded-2xl overflow-hidden">
                  <div className="bg-surface-0 px-4 py-3 border-b border-border flex items-center justify-between">
                    <span className="font-mono text-xs font-bold text-text-primary">index.js boilerplate</span>
                  </div>
                  <pre className="p-4 bg-surface-2 text-[11px] font-mono text-text-primary overflow-x-auto leading-relaxed">
{`// 1. In-memory storage dictionary
let db = {
  "/": [
    { name: "welcome.txt", path: "/welcome.txt", entry_type: "file", size: 21, modified: new Date().toISOString() }
  ]
};
let files = {
  "/welcome.txt": "Welcome to FilePilot!"
};

// 2. Register File Protocol Client
FilePilotAPI.registerProtocol("customrest", {
  connect: async (config) => {
    const endpoint = await FilePilotAPI.getSetting("endpoint_url") || "https://api.internal";
    FilePilotAPI.log("info", "Connected customrest plugin to endpoint: " + endpoint);
    return {
      capabilities: {
        can_resume: false,
        can_rename: true,
        can_chmod: false
      }
    };
  },
  disconnect: async () => {
    FilePilotAPI.log("info", "Disconnected customrest plugin.");
  },
  listDir: async (path) => {
    const key = path.replace(/\\/$/, "") || "/";
    const entries = db[key];
    if (!entries) throw new Error("Path not found: " + path);
    return entries;
  },
  mkdir: async (path, recursive) => {
    const key = path.replace(/\\/$/, "");
    if (db[key]) return;
    db[key] = [];
    const parts = key.split("/");
    const name = parts.pop();
    const parent = parts.join("/") || "/";
    if (db[parent]) {
      db[parent].push({ name, path: key, entry_type: "directory", modified: new Date().toISOString() });
    }
  },
  stat: async (path) => {
    const key = path.replace(/\\/$/, "") || "/";
    if (key === "/") return { name: "/", path: "/", entry_type: "directory" };
    const parts = key.split("/");
    const name = parts.pop();
    const parent = parts.join("/") || "/";
    const entry = (db[parent] || []).find(e => e.path === key);
    if (!entry) throw new Error("File not found: " + path);
    return entry;
  },
  deleteFile: async (path) => {
    const parts = path.split("/");
    const name = parts.pop();
    const parent = parts.join("/") || "/";
    if (db[parent]) db[parent] = db[parent].filter(e => e.path !== path);
    delete files[path];
  },
  rename: async (from, to) => {
    const content = files[from];
    if (content !== undefined) {
      files[to] = content;
      delete files[from];
    }
  },
  readFile: (path, offset, onChunk, onEnd, onError) => {
    try {
      const content = files[path] || "";
      const bytes = new TextEncoder().encode(content);
      onChunk(bytes.slice(offset));
      onEnd();
    } catch(e) {
      onError(e);
    }
  },
  writeFileStart: async (path, offset, totalSize) => {
    let chunks = [];
    return {
      writeChunk: async (bytes) => {
        chunks.push(bytes);
      },
      writeEnd: async () => {
        let totalLen = chunks.reduce((acc, curr) => acc + curr.length, 0);
        let combined = new Uint8Array(totalLen);
        let pos = 0;
        for (let chunk of chunks) {
          combined.set(chunk, pos);
          pos += chunk.length;
        }
        files[path] = new TextDecoder().decode(combined);
        const parts = path.split("/");
        const name = parts.pop();
        const parent = parts.join("/") || "/";
        if (!db[parent]) db[parent] = [];
        if (!db[parent].find(e => e.path === path)) {
          db[parent].push({ name, path, entry_type: "file", size: totalLen, modified: new Date().toISOString() });
        }
      }
    };
  }
});

// 3. Register Sidebar Status Panel (also list "stats-panel" under "panels" in manifest.json)
FilePilotAPI.registerPanel("stats-panel", {
  title: "API Connections Stats",
  icon: "Shield",
  render: () => \`
    <div style="padding: 16px; font-family: sans-serif; color: #1e293b;">
      <h4 style="margin:0 0 6px 0; font-size:13px;">API Status Overview</h4>
      <p style="margin:0; font-size:11px; color:#64748b;">\${Object.keys(files).length} files stored</p>
      <button data-action="clear">Clear all files</button>
    </div>
  \`,
  onAction: async (action) => {
    if (action === "clear") files = {};
  }
});`}
                  </pre>
                </div>
              </div>
            )}

            {/* 9. DEBUGGING & TROUBLESHOOTING */}
            {activeSubTab === 'debugging' && (
              <div className="space-y-6">
                <div className="space-y-2">
                  <h2 className="text-xl font-black text-text-primary">Debugging & Troubleshooting</h2>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    FilePilot runs its user interface inside a standard system webview engine (Chromium on Windows). This means you have access to a full suite of web debugging utilities:
                  </p>
                </div>

                <div className="bg-surface-3 border border-border/80 p-5 rounded-2xl space-y-3">
                  <h3 className="text-xs font-bold text-slate-950 uppercase tracking-wider flex items-center gap-1.5">
                    <Bug size={14} className="text-[#00b857]" />
                    <span>How to Access Web DevTools</span>
                  </h3>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    Open the Web Inspector context menu directly inside FilePilot:
                  </p>
                  <ul className="list-disc pl-5 text-xs text-text-secondary space-y-2">
                    <li>
                      <b>Keyboard Shortcut:</b> Press <kbd className="bg-surface-2 px-1 py-0.5 rounded border border-border shadow-sm font-sans font-bold">F12</kbd> or <kbd className="bg-surface-2 px-1 py-0.5 rounded border border-border shadow-sm font-sans font-bold">Ctrl + Shift + I</kbd> when the application has window focus.
                    </li>
                    <li>
                      <b>Debugging in Inspector:</b> In the DevTools window, navigate to the <b>"Console"</b> tab to review script logs or use the <b>"Sources"</b> tab to set breakpoints in your plugin. Each plugin appears there as its own worker, named <code>plugin:&lt;id&gt;</code>.
                    </li>
                  </ul>
                </div>

                <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl space-y-1">
                  <h4 className="text-xs font-bold text-amber-800 uppercase">💡 Developer Tip</h4>
                  <p className="text-[11px] text-amber-700 leading-normal">
                    You can insert the <code>debugger;</code> keyword directly into your plugin Javascript script source. If DevTools is open, the web view will automatically halt execution on that line so you can step-debug variables.
                  </p>
                </div>
              </div>
            )}

          </div>
        </div>
      </div>
    </div>
  );
}
