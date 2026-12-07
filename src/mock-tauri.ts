// Tauri Browser Mock
if (typeof window !== 'undefined' && !(window as any).__TAURI_INTERNALS__) {
  console.log("Injecting Tauri Browser Mock...");
  
  (window as any).__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: 'main' },
      currentWebview: { label: 'main' }
    },
    transformCallback: (_callback: any) => {
      return Promise.resolve(Math.floor(Math.random() * 1000000));
    },
    invoke: async (cmd: string, args?: any) => {
      console.log("[Tauri Mock Invoke]", cmd, args);
      if (cmd === 'get_system_drives') {
        return ['C:\\', 'D:\\'];
      }
      if (cmd === 'list_plugins') {
        return [
          {
            enabled: true,
            manifest: {
              id: 'mock-vault',
              name: 'Mock Vault',
              version: '1.0.0',
              description: 'Simulates a vault storage protocol. Reads and writes files to a mock in-memory database.',
              entry: 'index.js',
              protocol: {
                scheme: 'mockvault',
                name: 'Mock Vault'
              },
              settings: [
                {
                  key: 'endpoint',
                  label: 'Endpoint URL',
                  type: 'text',
                  default: 'https://vault.mock.internal'
                },
                {
                  key: 'mock_token',
                  label: 'Security Token',
                  type: 'password',
                  default: 'hvs.dummy_vault_token'
                }
              ],
              panels: [
                {
                  id: 'vault-stats',
                  title: 'Mock Vault Stats',
                  icon: 'Shield'
                }
              ]
            }
          }
        ];
      }
      if (cmd === 'load_plugin_script') {
        return `
let files = 1;
FilePilotAPI.registerProtocol("mockvault", {
  connect: async (config) => {
    FilePilotAPI.log("info", "MockVault connected!");
    return { capabilities: {} };
  },
  listDir: async (path) => {
    return [
      { name: "mock-secrets.txt", path: "/mock-secrets.txt", entry_type: "file", size: 1024 }
    ];
  }
});
FilePilotAPI.registerPanel("vault-stats", {
  title: "Mock Vault Stats",
  icon: "Shield",
  render: () => \`
      <div style="padding: 16px; color: #1e293b; text-align: left;">
        <h3 style="font-size: 14px; font-weight: bold; margin: 0 0 8px 0;">Mock Vault Stats</h3>
        <p style="font-size: 12px; color: #64748b; margin: 0 0 12px 0;">Running inside Browser Mock Mode</p>
        <div style="background: #f1f5f9; padding: 8px; border-radius: 6px; font-size: 11px; margin-bottom: 12px;">
          Files: \${files} | window: \${typeof window} | fetch: \${typeof fetch} | indexedDB: \${typeof indexedDB}
        </div>
        <img src="x" onerror="document.title='HACKED'"><script>document.title='HACKED2'</script>
        <a href="javascript:alert(1)">bad link</a>
        <button data-action="reset" style="border: none; background: #ef4444; color: white; padding: 6px 12px; border-radius: 4px; font-size: 11px; cursor: pointer;">Reset Vault Database</button>
      </div>
    \`,
  onAction: async (action) => {
    if (action === "reset") { files = 0; await FilePilotAPI.notify("Vault reset", "done"); }
  }
});
        `;
      }
      if (cmd === 'list_profiles') {
        const p = (id: string, name: string, protocol: string, host: string, folder?: string) => ({
          id, name, protocol, host, port: protocol === 'sftp' ? 22 : 21, username: 'deploy', options: {}, folder, tags: [],
        });
        return [
          p('p1', 'Shop server', 'sftp', 'shop.example.com', 'Clients/Acme'),
          p('p2', 'Archive bucket', 's3', 'acme-archive'),
          p('p3', 'Staging', 'sftp', 'staging.example.com', 'Clients/Acme'),
          p('p4', 'Legacy FTP', 'ftp', 'ftp.example.org', 'Old'),
          p('p5', 'Blog', 'sftp', 'blog.example.net'),
        ];
      }
      if (cmd === 'get_app_info') {
        return { name: "FilePilot Browser", version: __APP_VERSION__, supported_protocols: ["local", "sftp", "mockvault"] };
      }
      if (cmd === 'list_local_directory') {
        return { resolved_path: 'C:\\', entries: [{ name: 'TestFolder', path: 'C:\\TestFolder', entry_type: 'directory' }] };
      }
      if (cmd === 'get_setting') {
        return null;
      }
      if (cmd === 'list_sync_jobs') {
        const ago = (min: number) => new Date(Date.now() - min * 60000).toISOString();
        return [
          {
            id: 'job-1', name: 'Nightly website backup', source_profile: null, source_path: 'C:/Sites/shop',
            dest_profile: 'p1', dest_path: '/backups/shop', direction: 'upload', schedule: '0 2 * * *', enabled: 1,
            last_run: ago(420), created_at: '2026-11-01 10:00:00', last_status: 'success',
            last_message: '42 files copied (18.3 MB), 1,204 unchanged', last_duration_ms: 95000, options: '{}',
          },
          {
            id: 'job-2', name: 'Reports to S3', source_profile: 'p1', source_path: '/var/reports',
            dest_profile: 'p2', dest_path: 'reports/', direction: 'remote', schedule: '30 9 * * 1-5', enabled: 1,
            last_run: ago(1500), created_at: '2026-11-01 10:00:00', last_status: 'partial',
            last_message: '3 files copied (2.1 MB), 1 failed (first: /var/reports/q3.xlsx: Permission denied)', last_duration_ms: 4000, options: '{}',
          },
          {
            id: 'job-3', name: 'Photos archive', source_profile: null, source_path: 'D:/Photos',
            dest_profile: 'p2', dest_path: 'photos/', direction: 'upload', schedule: '0 3 * * 0', enabled: 0,
            last_run: null, created_at: '2026-11-01 10:00:00', last_status: null, last_message: null, options: '{}',
          },
        ];
      }
      if (cmd === 'running_sync_jobs') {
        return {};
      }
      if (cmd === 'get_unresolved_conflicts') {
        return [
          { id: 'c1', job_id: 'job-1', file_path: 'config/settings.php', local_path: 'C:/Sites/shop/config/settings.php', remote_path: '/backups/shop/config/settings.php', local_size: 2048, local_mtime: new Date().toISOString(), remote_size: 2101, remote_mtime: new Date().toISOString() },
        ];
      }
      if (cmd === 'preview_schedule') {
        const n = args?.count ?? 3;
        return Array.from({ length: n }, (_, i) => new Date(Date.now() + (i + 1) * 86400000 / 2).toISOString());
      }
      if (cmd === 'get_global_speed_limit') {
        return 0;
      }
      if (cmd === 'fetch_plugin_registry') {
        return {
          url: 'https://raw.githubusercontent.com/abhibagul/filepilot-plugins/main/registry.json',
          plugins: [
            { id: 'com.example.b2', name: 'Backblaze tools', version: '1.2.0', author: 'Jane Doe', description: 'Lifecycle rules and hidden-file cleanup for B2 buckets.', download: 'https://example.com/a.zip', sha256: 'a'.repeat(64), tags: ['cloud', 'panel'], verified: true, homepage: 'https://github.com/example/b2' },
            { id: 'com.example.rsync', name: 'Rsync over SSH', version: '0.4.1', author: 'Sam Lee', description: 'Adds an rsync:// protocol that uses rsync on the server for fast delta transfers.', download: 'https://example.com/b.zip', sha256: 'b'.repeat(64), tags: ['protocol'] },
          ],
        };
      }
      if (cmd === 'preview_migration') {
        return { files: 1284, bytes: 5_812_000_000, to_copy: 1250, bytes_to_copy: 5_700_000_000, unchanged: 34, links_skipped: 2 };
      }
      if (cmd === 'backup_revert_file') {
        return `.filepilot-sync-backups/revert/${args.path.replace(/[\/\\:*?"<>|]/g, '_')}_mock.bak`;
      }
      return [];
    }
  };

  (window as any).__TAURI__ = {
    core: {
      invoke: (window as any).__TAURI_INTERNALS__.invoke
    },
    event: {
      listen: async (event: string, handler: any) => {
        const id = await (window as any).__TAURI_INTERNALS__.transformCallback(handler);
        return () => console.log("[Tauri Mock Unlisten]", event, id);
      }
    }
  };
}
export {};
