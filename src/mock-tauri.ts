import { starterFiles } from './lib/pluginStarter';
import { KIT_DEMO_ICON, KIT_DEMO_ID, KIT_DEMO_MANIFEST, KIT_DEMO_README, KIT_DEMO_SCRIPT } from './mock-plugins';

/** Settings and plugin secrets saved while the preview runs. */
const mockSaved: Record<string, string> = {};
// Tauri Browser Mock
if (typeof window !== 'undefined' && !(window as any).__TAURI_INTERNALS__) {
  console.log("Injecting Tauri Browser Mock...");
  
  // Events: listen() registers a callback; window.__mockEmit(event, payload)
  // calls the ones listening (for screenshots and tests in the browser).
  const callbacks = new Map<number, (data: any) => void>();
  const listeners = new Map<string, number[]>();
  (window as any).__mockEmit = (event: string, payload: any) => {
    for (const id of listeners.get(event) ?? []) callbacks.get(id)?.({ event, id, payload });
  };
  (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };

  (window as any).__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: 'main' },
      currentWebview: { label: 'main' }
    },
    transformCallback: (callback: any) => {
      const id = Math.floor(Math.random() * 1000000);
      if (typeof callback === 'function') callbacks.set(id, callback);
      return id;
    },
    invoke: async (cmd: string, args?: any) => {
      if (cmd === 'save_setting') {
        mockSaved[args?.key] = String(args?.value ?? '');
        return null;
      }
      if (cmd === 'get_setting' && args?.key in mockSaved) return mockSaved[args.key];
      if (cmd === 'set_plugin_secret') {
        mockSaved[`secret:${args?.pluginId}:${args?.key}`] = String(args?.value ?? '');
        return null;
      }
      if (cmd === 'get_plugin_secret') return mockSaved[`secret:${args?.pluginId}:${args?.key}`] || null;
      // Plugins a test page hands in (window.__mockPlugins), and its fake web (window.__mockHttp).
      const extra: { manifest: any; script: string; icon?: string; readme?: string; changelog?: string }[] = (window as any).__mockPlugins ?? [];
      const given = extra.find((x) => x.manifest.id === args?.pluginId);
      if (cmd === 'load_plugin_script' && given) return given.script;
      if (cmd === 'plugin_page' && given) return { manifest: given.manifest, readme: given.readme, changelog: given.changelog, icon: given.icon };
      if (cmd === 'web_request' && (window as any).__mockHttp) {
        const r = await (window as any).__mockHttp(args.request.url, args.request);
        return { headers: {}, ok: (r.status ?? 200) < 400, status: 200, body: '', ...r };
      }
      if (cmd === 'load_plugin_script' && args?.pluginId === KIT_DEMO_ID) return KIT_DEMO_SCRIPT;
      if (cmd === 'plugin_page' && args?.pluginId === KIT_DEMO_ID) return { manifest: KIT_DEMO_MANIFEST, readme: KIT_DEMO_README, icon: KIT_DEMO_ICON };
      console.log("[Tauri Mock Invoke]", cmd, args);
      if (cmd === 'plugin:event|listen') {
        listeners.set(args.event, [...(listeners.get(args.event) ?? []), args.handler]);
        return args.handler;
      }
      if (cmd === 'plugin:event|unlisten') {
        listeners.set(args.event, (listeners.get(args.event) ?? []).filter((id) => id !== args.eventId));
        return null;
      }
      // window.__mockSshFail = 'reason': SSH sessions fail to start (screenshots of that state).
      if (cmd === 'start_ssh_pty_session' && (window as any).__mockSshFail) {
        throw (window as any).__mockSshFail;
      }
      // The usual folders (lib/localPlaces): Audio 1, Document 6, Download 7, Picture 8, Video 10, Desktop 18, Home 21.
      if (cmd === 'plugin:path|resolve_directory') {
        const dirs: Record<number, string> = { 1: 'Music', 6: 'Documents', 7: 'Downloads', 8: 'Pictures', 10: 'Videos', 18: 'Desktop', 21: '' };
        const sub = dirs[args?.directory];
        if (sub === undefined) return 'C:\\Users\\abbyb\\AppData';
        return sub ? `C:\\Users\\abbyb\\${sub}` : 'C:\\Users\\abbyb';
      }
      if (cmd === 'drive_details') {
        const G = 1024 ** 3;
        return [
          { path: 'C:\\', label: 'Windows (C:)', kind: 'fixed', total: 476 * G, free: 81 * G },
          { path: 'D:\\', label: 'Data (D:)', kind: 'fixed', total: 931 * G, free: 22 * G },
          { path: 'E:\\', label: 'USB drive (E:)', kind: 'removable', total: 58 * G, free: 41 * G },
          { path: 'Z:\\', label: 'Network drive (Z:)', kind: 'network', total: 2000 * G, free: 640 * G },
        ];
      }
      if (cmd === 'autostart_enabled' || cmd === 'started_hidden') return false;
      if (cmd === 'set_tray' || cmd === 'set_autostart' || cmd === 'hide_to_tray' || cmd === 'quit_app') return null;
      if (cmd === 'chmod_tree') return { folders: 12, files: 340, failed: [], by_server: true };
      if (cmd === 'app_info') {
        return { version: '0.5.0', os: 'Windows', os_version: '10 (19045)', arch: 'x86_64', webview: '131.0.2903.112', debug: false, data_dir: 'C:\\Users\\me\\AppData\\Roaming\\com.filepilot.app', log_dir: 'C:\\Users\\me\\AppData\\Local\\com.filepilot.app\\logs' };
      }
      if (cmd === 'open_data_folder' || cmd === 'open_log_folder') return null;
      if (cmd === 'window_frame') {
        return { custom: true, outline: true };
      }
      if (cmd === 'plugin:window|is_maximized') {
        return false;
      }
      if (cmd === 'mcp_undo') {
        return 'Put back the earlier /var/www/.htaccess';
      }
      if (cmd === 'get_system_drives') {
        return ['C:\\', 'D:\\'];
      }
      if (cmd === 'list_plugins') {
        return [
          { enabled: true, manifest: KIT_DEMO_MANIFEST, icon: KIT_DEMO_ICON },
          ...(((window as any).__mockPlugins ?? []) as { manifest: any; icon?: string }[]).map((x) => ({ enabled: true, manifest: x.manifest, icon: x.icon })),
          { enabled: true, manifest: JSON.parse(starterFiles('Word tools')['manifest.json']) },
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
      if (cmd === 'load_plugin_script' && args?.pluginId === 'local.word-tools') {
        return starterFiles('Word tools')['index.js'];
      }
      if (cmd === 'read_file_content') {
        return 'User-agent: *'+'\n'+'Disallow: /wp-admin/'+'\n'+'Allow: /wp-admin/admin-ajax.php'+'\n\n'+'Sitemap: https://shop.example.com/sitemap.xml'+'\n';
      }
      if (cmd === 'read_file_binary') {
        if (String(args?.path ?? '').endsWith('.svg')) {
          return btoa('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200"><rect x="40" y="30" width="110" height="90" rx="14" fill="#0b2a36"/><path d="M70 95 140 55 112 112 100 92z" fill="#22c55e"/><text x="40" y="165" font-family="sans-serif" font-size="34" font-weight="700" fill="#0b2a36">File<tspan fill="#22c55e">Pilot</tspan></text></svg>');
        }
        if (/\.png$/i.test(String(args?.path ?? ''))) {
          // A PNG's header (2400 × 1350): enough for plugins that read an image's size.
          const head = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x09, 0x60, 0, 0, 0x05, 0x46, 8, 6, 0, 0, 0];
          return btoa(String.fromCharCode(...head));
        }
        return btoa(String(args?.path ?? '').endsWith('.csv') ? 'name,size,changed\nindex.html,1204,today\nlogo.png,5521,yesterday' : 'Hello from FilePilot.\nA second line here.');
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
        const p = (id: string, name: string, protocol: string, host: string, folder?: string, options: Record<string, string> = {}, tags: string[] = []) => ({
          id, name, protocol, host, port: protocol === 'sftp' ? 22 : 21, username: 'deploy', options, folder, tags,
          credential_id: id === 'p4' ? undefined : id,
        });
        return [
          p('p1', 'Shop server', 'sftp', 'shop.example.com', 'Clients/Acme', { ui_production: 'true', ui_web_url: 'https://shop.example.com', ui_web_root: '/var/www' }, ['favorite']),
          p('p2', 'Archive bucket', 's3', 'acme-archive'),
          p('p3', 'Staging', 'sftp', 'staging.example.com', 'Clients/Acme', { ui_color: 'green' }),
          p('p4', 'Legacy FTP', 'ftp', 'ftp.example.org', 'Old', { ui_color: 'orange' }, ['imported:filezilla']),
          p('p5', 'Blog', 'sftp', 'blog.example.net', undefined, {}, ['favorite']),
        ];
      }
      if (cmd === 'get_app_info') {
        return { name: "FilePilot Browser", version: __APP_VERSION__, supported_protocols: ["local", "sftp", "mockvault"] };
      }
      if (cmd === 'list_local_directory') {
        const dir = String(args?.path ?? 'C:\\').replace(/\\$/, '');
        const m = (d: number) => new Date(Date.UTC(2026, 11, 20) - d * 86400000).toISOString();
        const e = (name: string, type: string, size: number | null, d: number) => ({ name, path: `${dir}\\${name}`, entry_type: type, size: size ?? undefined, modified: m(d) });
        return {
          resolved_path: dir.length <= 2 ? dir + '\\' : dir,
          entries: [
            e('.cache', 'directory', null, 4),
            e('Projects', 'directory', null, 0),
            e('TestFolder', 'directory', null, 12),
            e('A folder with a really long name for checking truncation in the pane', 'directory', null, 60),
            e('notes.txt', 'file', 40, 1),
            e('pages.csv', 'file', 60, 2),
            e('Screenshot 2026-12-20 093746 - FilePilot session restore.png', 'file', 482_113, 0),
            e('installer-filepilot-0.5.0-x64-setup.exe', 'file', 14_200_000, 0),
          ],
        };
      }
      if (cmd === 'get_setting') {
        const mcp: Record<string, string> = {
          mcp_enabled: 'true',
          mcp_access: JSON.stringify({ p3: 'write', p1: 'ask' }),
          mcp_roots: JSON.stringify({ p3: '/var/www/staging' }),
          mcp_folders: JSON.stringify(['C:\\Users\\me\\Projects\\shop']),
        };
        return mcp[args?.key] ?? null;
      }
      if (cmd === 'mcp_server_command') {
        return { program: 'C:\\Program Files\\FilePilot\\FilePilot.exe', args: ['mcp'] };
      }
      if (cmd === 'mcp_agent_apps') {
        return [
          { id: 'claude_code', installed: true, added: true, outdated: true, config_path: null },
          { id: 'claude_desktop', installed: true, added: false, outdated: false, config_path: 'C:\\Users\\me\\AppData\\Roaming\\Claude\\claude_desktop_config.json' },
          { id: 'cursor', installed: false, added: false, outdated: false, config_path: 'C:\\Users\\me\\.cursor\\mcp.json' },
        ];
      }
      if (cmd === 'mcp_activity') {
        const ago = (min: number) => new Date(Date.now() - min * 60000).toISOString();
        return [
          { time: ago(0.5), client: 'You, in FilePilot', tool: 'undo', connection: 'Staging', target: 'Delete /var/www/staging/tmp', ok: true },
          { time: ago(0.7), client: 'Claude Code 2.1', tool: 'create_folder', connection: 'Staging', target: '/var/www/staging/tmp', ok: true, id: 'u3', undo: { kind: 'remove', path: '/var/www/staging/tmp', is_dir: true }, undone: true },
          { time: ago(1), client: 'Claude Code 2.1', tool: 'write_text_file', connection: 'Staging', target: '/var/www/.htaccess', ok: true, detail: '1.2 KB', id: 'u1', undo: { kind: 'restore', path: '/var/www/.htaccess', is_dir: false } },
          { time: ago(2), client: 'Claude Code 2.1', tool: 'read_text_file', connection: 'Staging', target: '/var/www/.htaccess', ok: true, detail: '1.1 KB read' },
          { time: ago(3), client: 'Claude Code 2.1', tool: 'delete', connection: 'Shop server', target: '/var/www/cache', ok: false, detail: "'Shop server' is marked as production in FilePilot, so agents can only read it." },
          { time: ago(4), client: 'Claude Code 2.1', tool: 'list_directory', connection: 'Staging', target: '/var/www', ok: true, detail: '14 items' },
          { time: ago(5), client: 'Claude Code 2.1', tool: 'list_connections', ok: true },
        ];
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
      // Routes (Tor): kept here; connections follow them as the backend does.
      const routes = ((window as any).__mockRoutes ??= []) as any[];
      const routeOf = (profileId?: string) => routes.find((r) => r.all || (profileId && r.profiles.includes(profileId)));
      if (cmd === 'connect_to_server' || cmd === 'reconnect_connection') {
        const r = args?.request ?? {};
        return { connection_id: args?.connectionId ?? `mock-${r.profile_id ?? r.host}`, host: r.host ?? 'mock.example.com', protocol: r.protocol ?? 'sftp', connected: true, route: routeOf(r.profile_id)?.label ?? null };
      }
      if (cmd === 'set_plugin_route') {
        const kept = routes.filter((r) => r.owner !== args.pluginId);
        if (args.route) kept.push({ owner: args.pluginId, label: args.route.label, host: args.route.host, port: args.route.port, all: !!args.route.all, profiles: args.route.profiles ?? [] });
        (window as any).__mockRoutes = kept;
        return null;
      }
      if (cmd === 'list_routes') return routes;
      // Databases (plugins): a pretend MySQL "shop" with a few tables.
      if (cmd === 'db_connect') return { handle: `db-${Date.now().toString(36)}`, engine: 'mysql', server: 'MySQL 8.0.36', version: '8.0.36', database: args?.spec?.database ?? 'shop', tunnel: !!args?.ssh };
      if (cmd === 'db_close' || cmd === 'db_close_owner' || cmd === 'db_cancel') return null;
      if (cmd === 'db_pick_file') return args?.save ? `C:\\Users\\abbyb\\Downloads\\${args?.name ?? 'export.csv'}` : 'C:\\Users\\abbyb\\Downloads\\shop-backup.sql.gz';
      if (cmd === 'db_export') return 1284;
      if (cmd === 'db_dump') return { tables: 6, rows: 18342, views: 1, notes: [] };
      if (cmd === 'db_import') return { statements: 412, failed: 0, errors: [] };
      if (cmd === 'db_query') {
        const q = String(args?.sql ?? '');
        const C = (...names: string[]) => names.map((n) => { const [name, type] = n.split(':'); return { name, type: type ?? 'VARCHAR' }; });
        const R = (columns: any[], rows: any[][]) => [{ columns, rows, rowCount: rows.length, truncated: false, rowsAffected: 0, lastInsertId: null }];
        if (/^SHOW DATABASES/i.test(q)) return R(C('Database'), [['information_schema'], ['shop'], ['shop_staging'], ['mysql']]);
        if (/information_schema\.TABLES/i.test(q)) return R(C('TABLE_NAME', 'TABLE_TYPE', 'TABLE_ROWS:BIGINT', 'SIZE:BIGINT'), [['wp_actionscheduler_actions', 'BASE TABLE', 806, 802816], ['wp_actionscheduler_logs', 'BASE TABLE', 2451, 540672], ['wp_comments', 'BASE TABLE', 38, 65536], ['wp_customers', 'BASE TABLE', 1284, 245760], ['wp_options', 'BASE TABLE', 772, 2097152], ['wp_postmeta', 'BASE TABLE', 2909, 1048576], ['wp_posts', 'BASE TABLE', 334, 1572864], ['wp_recent_orders', 'VIEW', null, null], ['wp_usermeta', 'BASE TABLE', 384, 81920], ['wp_users', 'BASE TABLE', 6, 16384]]);
        if (/information_schema\.COLUMNS/i.test(q)) return R(C('c', 't', 'n', 'd', 'k', 'e'), [['id', 'int unsigned', 'NO', null, 'PRI', 'auto_increment'], ['name', 'varchar(80)', 'NO', null, '', ''], ['email', 'varchar(120)', 'YES', null, 'UNI', ''], ['country', 'char(2)', 'YES', 'DE', '', ''], ['orders', 'int', 'NO', '0', '', ''], ['created_at', 'datetime', 'NO', 'CURRENT_TIMESTAMP', '', 'DEFAULT_GENERATED']]);
        if (/^SHOW INDEX/i.test(q)) return R(C('Table', 'Non_unique:INT', 'Key_name', 'Seq:INT', 'Column_name'), [['customers', 0, 'PRIMARY', 1, 'id'], ['customers', 0, 'email', 1, 'email'], ['customers', 1, 'country_idx', 1, 'country']]);
        if (/^SHOW CREATE/i.test(q)) return R(C('Table', 'Create Table'), [['customers', "CREATE TABLE `customers` (\n  `id` int unsigned NOT NULL AUTO_INCREMENT,\n  `name` varchar(80) NOT NULL,\n  `email` varchar(120) DEFAULT NULL,\n  `country` char(2) DEFAULT 'DE',\n  `orders` int NOT NULL DEFAULT '0',\n  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,\n  PRIMARY KEY (`id`),\n  UNIQUE KEY `email` (`email`),\n  KEY `country_idx` (`country`)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4"]]);
        if (/^SELECT \* FROM `shop`\.`/i.test(q)) {
          const names = ['Ana Weber', 'Ben Okafor', 'Chloé Martin', 'Dev Patel', 'Emma Rossi', 'Farid Haddad', 'Grace Kim', 'Hugo Silva', 'Ines García', 'Jonas Berg', 'Keiko Tanaka', 'Liam O’Brien'];
          const rows = names.map((n, i) => [i + 1, n, i === 4 ? null : `${n.split(' ')[0].toLowerCase()}@example.com`, ['DE', 'NG', 'FR', 'IN', 'IT', 'AE', 'KR', 'BR', 'ES', 'SE', 'JP', 'IE'][i], (i * 7) % 23, `2026-${String((i % 11) + 1).padStart(2, '0')}-${String((i * 3) % 27 + 1).padStart(2, '0')} 10:${String(i * 4).padStart(2, '0')}:00`]);
          return R(C('id:INT', 'name', 'email', 'country:CHAR', 'orders:INT', 'created_at:DATETIME'), rows);
        }
        if (/^\s*SELECT/i.test(q)) return R(C('country:CHAR', 'customers:BIGINT', 'revenue:DECIMAL'), [['DE', 412, '58210.40'], ['FR', 233, '31002.15'], ['IN', 198, '12880.00'], ['BR', 91, '9050.75']]);
        return [{ columns: [], rows: [], rowCount: 0, truncated: false, rowsAffected: 1, lastInsertId: null }];
      }
      // Docker (plugins): a pretend server's containers, over SSH.
      // Database plugins: sites' settings files found on the server.
      if (cmd === 'execute_ssh_command' && String(args?.command ?? '').includes('@@FILEPILOT@@')) {
        return "\n@@FILEPILOT@@/home/u1/public_html/wp-config.php\n<?php define('DB_NAME', 'shop'); define('DB_USER', 'shop'); define('DB_PASSWORD', 'x'); define('DB_HOST', 'localhost');\n@@FILEPILOT@@/home/u1/domains/blog.example/public_html/wp-config.php\n<?php define('DB_NAME', 'blog_wp'); define('DB_USER', 'blog'); define('DB_PASSWORD', 'y'); define('DB_HOST', 'localhost'); $table_prefix = 'bl_';\n@@FILEPILOT@@/home/u1/domains/app.example/.env\nDB_CONNECTION=mysql\nDB_DATABASE=app_prod\nDB_USERNAME=app\nDB_PASSWORD=z\n";
      }
      if (cmd === 'execute_ssh_command' && /docker /.test(String(args?.command ?? ''))) {
        const c = String(args.command).replace(/^sudo -n /, '');
        const J = (o: any) => JSON.stringify(o);
        const lab = (p: string, s: string) => `com.docker.compose.project=${p},com.docker.compose.service=${s},com.docker.compose.project.config_files=/srv/${p}/compose.yaml`;
        const ps = [
          { ID: 'a1', Names: 'shop-web-1', Image: 'nginx:1.27-alpine', Status: 'Up 3 days (healthy)', State: 'running', Ports: '0.0.0.0:80->80/tcp, 0.0.0.0:443->443/tcp', Labels: lab('shop', 'web') },
          { ID: 'a2', Names: 'shop-app-1', Image: 'ghcr.io/acme/shop:2.4.1', Status: 'Up 3 days', State: 'running', Ports: '9000/tcp', Labels: lab('shop', 'app') },
          { ID: 'a3', Names: 'shop-db-1', Image: 'mysql:8.0', Status: 'Up 3 days (healthy)', State: 'running', Ports: '3306/tcp', Labels: lab('shop', 'db') },
          { ID: 'a4', Names: 'shop-redis-1', Image: 'redis:7', Status: 'Up 3 days', State: 'running', Ports: '6379/tcp', Labels: lab('shop', 'redis') },
          { ID: 'b1', Names: 'uptime-kuma', Image: 'louislam/uptime-kuma:1', Status: 'Up 12 hours (unhealthy)', State: 'running', Ports: '0.0.0.0:3001->3001/tcp', Labels: '' },
          { ID: 'c1', Names: 'backup-job', Image: 'alpine:3.20', Status: 'Exited (0) 5 hours ago', State: 'exited', Ports: '', Labels: '' },
        ];
        if (c.startsWith('docker ps')) return ps.map(J).join('\n');
        if (c.startsWith('docker compose ls')) return J([{ Name: 'shop', Status: 'running(4)', ConfigFiles: '/srv/shop/compose.yaml' }]);
        if (c.startsWith('docker stats')) return ps.filter((p) => p.State === 'running').map((p, i) => J({ Name: p.Names, CPUPerc: `${(i * 1.7 + 0.3).toFixed(2)}%`, MemUsage: `${40 + i * 55}MiB / 3.8GiB`, MemPerc: '2%' })).join('\n');
        if (c.startsWith('docker logs')) return Array.from({ length: 40 }, (_, i) => `2026-12-22T10:${String(i).padStart(2, '0')}:0${i % 10}.000Z 172.18.0.${(i % 5) + 2} - - "GET /${['', 'shop', 'cart', 'api/products', 'missing'][i % 5]} HTTP/1.1" ${i % 5 === 4 ? 404 : 200} ${512 + i * 31}`).join('\n');
        if (c.startsWith('docker inspect')) return J([{ Mounts: [{ Type: 'bind', Source: '/srv/shop/html', Destination: '/usr/share/nginx/html', RW: false }, { Type: 'bind', Source: '/srv/shop/nginx.conf', Destination: '/etc/nginx/nginx.conf', RW: false }, { Type: 'volume', Name: 'shop_certs', Source: '/var/lib/docker/volumes/shop_certs/_data', Destination: '/etc/letsencrypt', RW: true }], Config: { Env: ['NGINX_HOST=shop.example.com', 'API_TOKEN=abc', 'TZ=Europe/Berlin'] } }]);
        if (c.startsWith('docker images')) return [['nginx', '1.27-alpine', 'sha256:11aa22bb33cc', '3 weeks ago', '48.3MB'], ['ghcr.io/acme/shop', '2.4.1', 'sha256:44dd55ee66ff', '5 days ago', '312MB'], ['ghcr.io/acme/shop', '2.3.9', 'sha256:77aa88bb99cc', '3 weeks ago', '309MB'], ['mysql', '8.0', 'sha256:aa11bb22cc33', '2 months ago', '590MB'], ['<none>', '<none>', 'sha256:dd44ee55ff66', '2 months ago', '301MB']].map(([Repository, Tag, ID, CreatedSince, Size]) => J({ Repository, Tag, ID, CreatedSince, Size })).join('\n');
        if (c.startsWith('docker volume ls')) return [J({ Name: 'shop_dbdata', Driver: 'local', Labels: 'com.docker.compose.project=shop' }), J({ Name: 'shop_certs', Driver: 'local', Labels: 'com.docker.compose.project=shop' }), J({ Name: 'kuma_data', Driver: 'local', Labels: '' })].join('\n');
        if (c.startsWith('docker network ls')) return [J({ Name: 'bridge', Driver: 'bridge', Scope: 'local', ID: 'n1n1n1n1n1n1' }), J({ Name: 'shop_default', Driver: 'bridge', Scope: 'local', ID: 'n2n2n2n2n2n2' }), J({ Name: 'host', Driver: 'host', Scope: 'local', ID: 'n3n3n3n3n3n3' })].join('\n');
        if (c.startsWith('docker system df')) return [J({ Type: 'Images', TotalCount: '5', Active: '3', Size: '1.56GB', Reclaimable: '610MB (39%)' }), J({ Type: 'Containers', TotalCount: '6', Active: '5', Size: '12.4MB', Reclaimable: '2.1kB (0%)' }), J({ Type: 'Local Volumes', TotalCount: '3', Active: '2', Size: '1.2GB', Reclaimable: '88MB (7%)' }), J({ Type: 'Build Cache', TotalCount: '14', Active: '0', Size: '420MB', Reclaimable: '420MB' })].join('\n');
        if (/prune/.test(c)) return 'Total reclaimed space: 301MB';
        if (/compose .* logs/.test(c)) return 'web-1  | 2026-12-22T10:00:00Z start worker process 29\napp-1  | 2026-12-22T10:00:01Z [info] Ready on :9000';
        return '';
      }
      // Git (plugins): a pretend repository in "Projects".
      if (cmd === 'find_upward') return /Projects/i.test(args?.path ?? '') && args?.name === '.git' ? String(args.path).replace(/([\\/]Projects).*$/i, '$1') : null;
      if (cmd === 'git_command_kind') return ['pull', 'commit', 'push', 'checkout'].includes(args?.args?.[0]) ? 'change' : 'read';
      if (cmd === 'run_git' || cmd === 'run_git_remote') {
        const a: string[] = args?.args ?? [];
        const now = Math.floor(Date.now() / 1000);
        const S = String.fromCharCode(31);
        const log = [
          ['9f2c1e4b7a0d3c5e8f1a2b4c6d8e0f1a3b5c7d9e', '9f2c1e4', 'Abhishek', 'abhi@example.com', now - 3600 * 2, 'HEAD -> main, origin/main', 'Speed up image uploads on slow links'],
          ['4b7a0d3c5e8f1a2b4c6d8e0f1a3b5c7d9e9f2c1e', '4b7a0d3', 'Priya', 'priya@example.com', now - 86400, 'tag: v1.4.0', 'Release 1.4.0'],
          ['0d3c5e8f1a2b4c6d8e0f1a3b5c7d9e9f2c1e4b7a', '0d3c5e8', 'Abhishek', 'abhi@example.com', now - 86400 * 3, '', 'Fix the cart total when a coupon is removed'],
          ['c5e8f1a2b4c6d8e0f1a3b5c7d9e9f2c1e4b7a0d3', 'c5e8f1a', 'Sam', 'sam@example.com', now - 86400 * 6, '', 'Move checkout styles into their own file'],
          ['e8f1a2b4c6d8e0f1a3b5c7d9e9f2c1e4b7a0d3c5', 'e8f1a2b', 'Priya', 'priya@example.com', now - 86400 * 12, '', 'First version of the shop'],
        ];
        const out = (stdout: string) => ({ code: 0, stdout, stderr: '', kind: 'read' });
        if (a[0] === 'status') return out('## main...origin/main [ahead 1, behind 2]\n M index.php\n M assets/app.js\n?? notes.txt\n');
        if (a[0] === 'for-each-ref') {
          const b = (ref: string, name: string, at: number, subject: string, head: string, up: string, track: string) => [ref, name, 'abc1234', now - at, subject, head, up, track].join(S);
          return out([
            b('refs/heads/main', 'main', 7200, 'Speed up image uploads on slow links', '*', 'origin/main', '[ahead 1, behind 2]'),
            b('refs/heads/checkout-redesign', 'checkout-redesign', 86400 * 2, 'New checkout layout', ' ', 'origin/checkout-redesign', ''),
            b('refs/remotes/origin/main', 'origin/main', 3600, 'Hotfix: coupon rounding', ' ', '', ''),
            b('refs/remotes/origin/checkout-redesign', 'origin/checkout-redesign', 86400 * 2, 'New checkout layout', ' ', '', ''),
            b('refs/remotes/origin/blog', 'origin/blog', 86400 * 9, 'Blog section', ' ', '', ''),
          ].join('\n'));
        }
        if (a[0] === 'remote') return out('git@github.com:abhibagul/shop.git\n');
        if (a[0] === 'rev-parse') return out('C:/Users/abbyb/Projects\n');
        if (a[0] === 'log') {
          const n = Number(a[a.indexOf('-n') + 1]) || (a.includes('-1') ? 1 : 50);
          return out(log.slice(0, n).map((r) => r.join(S)).join('\n') + '\n');
        }
        if (a[0] === 'show' && a.includes('--no-patch')) {
          const r = log.find((x) => x[0] === a[a.length - 1]) ?? log[0];
          return out([r[0], 'abc1234', r[2], r[3], r[4], r[5], `${r[6]}\n\nUploads now resume after a dropped connection,\nand large images are sent in parts.`].join(S));
        }
        if (a[0] === 'show' && a.includes('--name-status')) return out('M\tsrc/upload.ts\nA\tsrc/resume.ts\nR087\tsrc/old-chunks.ts\tsrc/chunks.ts\nD\tassets/legacy.js\nM\tassets/logo.png\n');
        if (a[0] === 'show' && a.includes('--numstat')) return out('42\t17\tsrc/upload.ts\n88\t0\tsrc/resume.ts\n6\t3\tsrc/{old-chunks.ts => chunks.ts}\n0\t120\tassets/legacy.js\n-\t-\tassets/logo.png\n');
        if (a[0] === 'show') return out('export function upload() {\n  return send();\n}\n');
        return out('');
      }
      if (cmd === 'probe_local_socks') return args?.port === 9150;
      if (cmd === 'plugin_data_folder') return `C:\\Users\\me\\AppData\\Roaming\\FilePilot\\plugin-data\\${args?.pluginId}`;
      if (cmd === 'background_program_status') return null;
      if (cmd === 'stop_background_program') return false;
      if (cmd === 'list_directory') {
        // A realistic site: long names, dotfiles, owners and permissions (for
        // screenshots that show overflow and truncation).
        const dir = String(args?.path ?? '/').replace(/\/$/, '') || '';
        const day = (d: number) => new Date(Date.UTC(2026, 11, 20) - d * 86400000).toISOString();
        const e = (name: string, type: string, size: number | null, d: number, perms: string) => ({
          name, path: `${dir}/${name}`, entry_type: type, size: size ?? undefined, modified: day(d), permissions: perms, owner: '1001', group: '1001',
        });
        return {
          resolved_path: dir || '/',
          entries: [
            e('.well-known', 'directory', null, 120, 'drwxr-xr-x'),
            e('assets', 'directory', null, 3, 'drwxr-xr-x'),
            e('blanchedalmond-lyrebird-996446.hostingersite.com', 'directory', null, 30, 'drwxr-xr-x'),
            e('node_modules', 'directory', null, 1, 'drwxr-xr-x'),
            e('uploads', 'directory', null, 0, 'drwxrwxr-x'),
            e('.htaccess', 'file', 1204, 200, '-rw-r--r--'),
            e('.env.production.local.backup-2026-12-01', 'file', 412, 19, '-rw-------'),
            e('1783230188877_3474ca791f45-web-optimised-hero-banner-final-v2.webp', 'file', 23800, 3, '-rw-r--r--'),
            e('index.php', 'file', 405, 2, '-rw-r--r--'),
            e('logo-transparent.svg', 'file', 1840, 4, '-rw-r--r--'),
            e('error_log', 'file', 48_219_330, 0, '-rw-r--r--'),
            e('backup-full-site-2026-12-19.tar.gz', 'file', 2_843_000_000, 1, '-rw-r--r--'),
            e('robots.txt', 'file', 68, 90, '-rw-r--r--'),
            e('wp-config.php', 'file', 3412, 45, '-rw-r-----'),
          ],
        };
      }
      if (cmd === 'find_changed') {
        const root = String(args?.root ?? '/var/www').replace(/\/$/, '');
        const ago = (h: number) => new Date(Date.now() - h * 3600000).toISOString();
        return {
          complete: true,
          by_server: true,
          files: [
            { path: `${root}/wp-content/uploads/2026/12/1783230188877_3474ca791f45-web-optimised-hero-banner-final-v2.webp`, size: 23800, modified: ago(0.2), changed: ago(0.2) },
            { path: `${root}/index.php`, size: 405, modified: ago(3), changed: ago(3) },
            { path: `${root}/wp-includes/js/suspicious-loader.min.js`, size: 18211, modified: ago(400), changed: ago(1) },
            { path: `${root}/.htaccess`, size: 1204, modified: ago(20), changed: ago(20) },
          ],
        };
      }
      if (cmd === 'take_launch_link' || cmd === 'link_handler_status') {
        return cmd === 'take_launch_link' ? null : { supported: true, registered: false };
      }
      if (cmd === 'bin_list') {
        const now = Date.now() / 1000;
        return {
          root: '/home/u253808308/.filepilot-bin',
          items: [
            { id: '1', name: 'index.html', original_path: '/home/u253808308/domains/blanchedalmond-lyrebird-996446.hostingersite.com/public_html/index.html', deleted_at: now - 300, is_dir: false, size: 2048 },
            { id: '2', name: 'old-theme-with-a-very-long-folder-name-that-keeps-going', original_path: '/home/u253808308/domains/shop/wp-content/themes/old-theme-with-a-very-long-folder-name-that-keeps-going', deleted_at: now - 90000, is_dir: true, size: null },
            { id: '3', name: '.htaccess', original_path: '/home/u253808308/public_html/.htaccess', deleted_at: now - 28.4 * 86400, is_dir: false, size: 1204 },
          ],
        };
      }
      if (cmd === 'run_sync_once') {
        const jobId = `workflow:${Date.now()}`;
        setTimeout(() => (window as any).__mockEmit('sync-job-finished', { job_id: jobId, name: args.sync.name, transfer_id: 't', status: 'success', message: '12 files copied (3.1 MB), 140 unchanged', conflicts: 0 }), 600);
        return { job_id: jobId, transfer_id: 't' };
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
      // Programs plugins open: a few "installed" ones; launches only logged.
      if (cmd === 'find_program' || cmd === 'program_info') {
        const installed = [
          'C:\\Program Files\\PuTTY\\putty.exe',
          'C:\\Windows\\System32\\OpenSSH\\ssh.exe',
          'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe',
          'C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
          'C:\\Program Files\\WinMerge\\WinMergeU.exe',
        ];
        const nameOf = (p: string) => p.split(/[\\/]/).pop()!.replace(/\.exe$/i, '');
        const wanted: string[] = cmd === 'find_program' ? args?.candidates ?? [] : [args?.program ?? ''];
        for (const w of wanted) {
          const hit = installed.find((p) => nameOf(p).toLowerCase() === nameOf(w).toLowerCase());
          if (hit) return { path: hit, name: nameOf(hit), icon: null };
        }
        return null;
      }
      if (cmd === 'launch_program') {
        console.info('[mock] launch', args?.program, args?.args);
        return args?.wait ? { code: 0, stdout: '', stderr: '' } : null;
      }
      if (cmd === 'local_copy') {
        return `C:\\Users\\me\\AppData\\Local\\Temp\\filepilot-launch\\copies\\${String(args?.path ?? '').split('/').pop()}`;
      }
      if (cmd === 'detect_editors') {
        return [
          { name: 'Visual Studio Code', path: 'C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe', icon: null },
          { name: 'Notepad++', path: 'C:\\Program Files\\Notepad++\\notepad++.exe', icon: null },
          { name: 'Notepad', path: 'C:\\Windows\\notepad.exe', icon: null },
        ];
      }
      if (cmd === 'unlock_imported_passwords') {
        await new Promise((r) => setTimeout(r, 300));
        const master = args?.masterPassword;
        return (args?.items || []).map((it: any) => {
          const k = it.locked.kind;
          if (k === 'securefx_v1' || k === 'securefx_v2') return { key: it.key, password: 'from-securefx' };
          if (k === 'cyberduck') return { key: it.key, error: 'not_found' };
          if (!master) return { key: it.key, error: 'needs_master_password' };
          return master === 'secret' ? { key: it.key, password: 'unlocked' } : { key: it.key, error: 'wrong_master_password' };
        });
      }
      if (cmd === 'test_connection') {
        await new Promise((r) => setTimeout(r, 500));
        const host = args?.request?.host;
        if (host === 'ftp.example.org') throw 'Authentication failed: FTP login: 530 Login incorrect.';
        if (host === 'acme-archive') throw 'Connection failed: connection timed out';
        return null;
      }
      if (cmd === 'get_global_speed_limit') {
        return 0;
      }
      if (cmd === 'fetch_plugin_registry') {
        return {
          url: 'https://raw.githubusercontent.com/abhibagul/filepilot-plugins/main/registry.json',
          plugins: [
            { id: 'com.example.b2', name: 'Backblaze tools', version: '1.2.0', author: 'Jane Doe', description: 'Lifecycle rules and hidden-file cleanup for B2 buckets.', download: 'https://example.com/a.zip', sha256: 'a'.repeat(64), tags: ['cloud', 'panel'], verified: true, homepage: 'https://github.com/example/b2' },
            { id: 'mock-vault', name: 'Mock vault', version: '1.1.0', author: 'FilePilot', description: 'A newer version of the installed mock plugin.', download: 'https://example.com/v.zip', sha256: 'c'.repeat(64), tags: ['protocol'] },
            { id: 'com.filepilot.cloudflare', name: 'Cloudflare cache purge', version: '1.0.0', author: 'FilePilot', description: 'Clear Cloudflare’s cache after you upload: everything, chosen addresses, or the files you right-click.', download: 'https://example.com/cf.zip', sha256: 'd'.repeat(64), tags: ['cloudflare', 'cache', 'website'], permissions: ['network'], adds: ['Workflow step “Clear Cloudflare cache”', '“Clear Cloudflare cache for these files” in the right-click menu'], verified: true, homepage: 'https://github.com/abhibagul/filepilot-plugins' },
            { id: 'com.filepilot.wordpress', name: 'WordPress helper', version: '1.0.0', author: 'FilePilot', description: 'Back up the database, switch maintenance mode and clear caches with WP-CLI over SSH.', download: 'https://example.com/wp.zip', sha256: 'e'.repeat(64), tags: ['wordpress', 'website', 'ssh'], min_app_version: '9.0.0', permissions: ['ssh'], adds: ['Workflow step “WordPress: back up the database”', 'Workflow step “WordPress: maintenance mode”', 'Workflow step “WordPress: clear caches”', '“WordPress: version and updates” in the right-click menu', '“WordPress: clear caches” in the right-click menu'], verified: true },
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
