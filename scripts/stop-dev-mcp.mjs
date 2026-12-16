// Runs before `npm run dev` (and so before `tauri dev`).
//
// Agent apps such as Claude Code start FilePilot's MCP server and keep it
// running. If they start it from this repo's build folder, Windows will not
// let the rebuild replace target/debug/filepilot.exe ("Access is denied").
// This stops those servers; the agent app starts a new one when needed.
// Other FilePilot processes (the app itself, installed copies) are left alone.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform === 'win32') {
  const target = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'target').toLowerCase() + path.sep;
  const query =
    "Get-CimInstance Win32_Process -Filter \"Name='filepilot.exe'\" | " +
    'ForEach-Object { "$($_.ProcessId)`t$($_.ExecutablePath)`t$($_.CommandLine)" }';
  let out = '';
  try {
    out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 15000,
    });
  } catch {
    process.exit(0); // Not worth failing the dev server over.
  }
  for (const line of out.split(/\r?\n/)) {
    const [pid, exe = '', cmd = ''] = line.split('\t');
    if (!pid || !exe.toLowerCase().startsWith(target) || !/\smcp\s*$/i.test(cmd)) continue;
    try {
      process.kill(Number(pid));
      console.log(`Stopped FilePilot's MCP server (process ${pid}) so the build can replace ${path.basename(exe)}.`);
    } catch {
      // Already gone.
    }
  }
}
