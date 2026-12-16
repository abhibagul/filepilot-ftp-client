import { FileCode, HelpCircle } from 'lucide-react';

export function MacroDocsTabPane() {
  return (
    <div className="flex-1 flex flex-col bg-surface-0 overflow-hidden text-left animate-scale-in text-text-primary">
      {/* Header */}
      <div className="px-5 py-4 border-b border-border bg-surface-1 flex items-center gap-2.5 shrink-0 shadow-sm">
        <HelpCircle size={18} className="text-[#00b857] animate-pulse" />
        <h3 className="text-sm font-bold text-text-primary uppercase tracking-wider">
          Macros & Automated Actions - Beginner Friendly Guide
        </h3>
      </div>

      {/* Docs Body Content */}
      <div className="flex-1 overflow-y-auto p-6 md:p-8 space-y-6 max-w-4xl mx-auto scrollbar-thin scrollbar-thumb-border">
        
        {/* Intro */}
        <div className="bg-surface-3 border border-border p-5 rounded-2xl shadow-sm space-y-3">
          <h4 className="text-base font-bold text-text-primary flex items-center gap-2">
            <FileCode size={16} className="text-[#00b857]" />
            <span>What are Macros?</span>
          </h4>
          <p className="text-xs leading-relaxed text-text-secondary">
            Think of a <b>Macro</b> as a smart checklist of actions that FilePilot performs automatically for you. 
            Instead of manually clicking around to copy folders, rename files, or backup directories every day, you can write a short list of instructions (a script) and let FilePilot do the hard work in one click.
          </p>
          <div className="p-3 bg-surface-2 rounded-xl border border-border text-xs text-text-secondary space-y-1">
            <p className="font-bold text-text-primary">💡 Easy Drag & Drop Shortcut:</p>
            <p>You don't need to type file paths manually! Simply grab any file or folder from your file pane and drag it directly into the script editor to automatically paste it.</p>
          </div>
        </div>

        {/* Connection Parameters */}
        <div className="bg-surface-3 border border-border p-5 rounded-2xl shadow-sm space-y-3">
          <h4 className="text-xs font-bold text-text-primary uppercase tracking-wider">How to tell the script which drive to use</h4>
          <p className="text-xs text-text-secondary leading-relaxed">
            When you instruct FilePilot to copy, move, or rename things, it needs to know whether the files are on your computer or a remote server.
          </p>
          <ul className="list-disc pl-5 text-xs text-text-secondary space-y-2">
            <li>
              <b>Your Computer (Local):</b> Use the word <code className="bg-surface-2 border border-border text-text-primary px-1 py-0.5 rounded font-semibold">null</code> (no quotes).
            </li>
            <li>
              <b>A saved connection:</b> its name, in quotes, e.g.{' '}
              <code className="bg-surface-2 border border-border text-text-primary px-1 py-0.5 rounded font-semibold">await fp.list('My server', '/var/www')</code>.
              FilePilot connects when needed and reuses the connection if it is already open. A wrong name stops with the list of
              your saved connections.
            </li>
            <li>
              <b>Try it safely:</b> <b>Test run</b> shows what the script would copy, delete or change, without doing it. A run
              where a step failed ends with “Finished with problems”, also if the script caught the error.
            </li>
          </ul>
        </div>

        {/* Automations */}
        <div className="bg-surface-3 border border-border p-5 rounded-2xl shadow-sm space-y-3">
          <h4 className="text-xs font-bold text-text-primary uppercase tracking-wider">Running a script automatically</h4>
          <p className="text-xs text-text-secondary leading-relaxed">
            In <b>Settings → Automations</b>, choose an event (an upload finishes, a connection opens, a scheduled job ends…)
            and <b>Run a script</b>. The script then gets <code className="bg-surface-2 border border-border text-text-primary px-1 py-0.5 rounded font-semibold">fp.event</code>{' '}
            with what happened, for example <code>fp.event.file</code>, <code>fp.event.remotePath</code>,{' '}
            <code>fp.event.connectionId</code> or <code>fp.event.status</code>. Run by hand, <code>fp.event</code> is <code>null</code>.
          </p>
          <p className="text-xs text-text-secondary leading-relaxed">
            Scripts run isolated from the app (no access to its windows or settings) and can be stopped at any time.
            Also available: <code>fp.readText(drive, path)</code>, <code>fp.writeText(drive, path, text)</code>,{' '}
            <code>fp.toast(message)</code>.
          </p>
        </div>

        <hr className="border-border" />

        {/* API Functions */}
        <div className="space-y-4">
          <h4 className="text-xs font-bold text-text-primary uppercase tracking-wider">Commands You Can Use</h4>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            
            {/* fp.list */}
            <div className="bg-surface-3 border border-border p-5 rounded-2xl shadow-sm space-y-2">
              <h5 className="text-xs font-bold text-text-primary">1. Look inside a folder</h5>
              <code className="text-[#00b857] font-mono font-bold text-xs block">await fp.list(drive, folderPath)</code>
              <p className="text-[11px] text-text-secondary leading-relaxed">
                Tells the script to look inside a folder and return a list of all files inside it.
              </p>
              <pre className="bg-surface-2 p-3 rounded-xl text-[11px] font-mono text-text-primary overflow-x-auto leading-relaxed">
{`// Look inside C:\\temp on your computer
const files = await fp.list(null, 'C:\\\\temp');

// Log the name of each file to the console
for (const file of files) {
  fp.log("Found file: " + file.name);
}`}
              </pre>
            </div>

            {/* fp.copy */}
            <div className="bg-surface-3 border border-border p-5 rounded-2xl shadow-sm space-y-2">
              <h5 className="text-xs font-bold text-text-primary">2. Copy a file or folder</h5>
              <code className="text-[#00b857] font-mono font-bold text-xs block">await fp.copy(fromDrive, source, toDrive, destination)</code>
              <p className="text-[11px] text-text-secondary leading-relaxed">
                Copies a file or folder from one place to another. Works between your computer and remote servers.
              </p>
              <pre className="bg-surface-2 p-3 rounded-xl text-[11px] font-mono text-text-primary overflow-x-auto leading-relaxed">
{`// Copy C:\\logs folder to a server's /backups folder
await fp.copy(null, 'C:\\\\logs', server, '/backups'); // server = await fp.connect('My S3 bucket')`}
              </pre>
            </div>

            {/* fp.move */}
            <div className="bg-surface-3 border border-border p-5 rounded-2xl shadow-sm space-y-2">
              <h5 className="text-xs font-bold text-text-primary">3. Move a file or folder</h5>
              <code className="text-[#00b857] font-mono font-bold text-xs block">await fp.move(fromDrive, source, toDrive, destination)</code>
              <p className="text-[11px] text-text-secondary leading-relaxed">
                Moves a file or folder. This is like copying, except it deletes the original file after it safely arrives at the destination.
              </p>
              <pre className="bg-surface-2 p-3 rounded-xl text-[11px] font-mono text-text-primary overflow-x-auto leading-relaxed">
{`// Move file from server to local folder
await fp.move(server, '/outbox/report.pdf', null, 'D:\\\\reports');`}
              </pre>
            </div>

            {/* fp.rename */}
            <div className="bg-surface-3 border border-border p-5 rounded-2xl shadow-sm space-y-2">
              <h5 className="text-xs font-bold text-text-primary">4. Rename a file or folder</h5>
              <code className="text-[#00b857] font-mono font-bold text-xs block">await fp.rename(drive, filePath, newName)</code>
              <p className="text-[11px] text-text-secondary leading-relaxed">
                Renames a file or folder. You just need to specify the path and the new name.
              </p>
              <pre className="bg-surface-2 p-3 rounded-xl text-[11px] font-mono text-text-primary overflow-x-auto leading-relaxed">
{`// Rename old.txt to new.txt locally
await fp.rename(null, 'C:\\\\old.txt', 'new.txt');`}
              </pre>
            </div>

            {/* fp.delete */}
            <div className="bg-surface-3 border border-border p-5 rounded-2xl shadow-sm space-y-2">
              <h5 className="text-xs font-bold text-text-primary">5. Delete a file or folder</h5>
              <code className="text-[#00b857] font-mono font-bold text-xs block">await fp.delete(drive, path)</code>
              <p className="text-[11px] text-text-secondary leading-relaxed">
                Permanently deletes a file or folder. Be careful with this one!
              </p>
              <pre className="bg-surface-2 p-3 rounded-xl text-[11px] font-mono text-text-primary overflow-x-auto leading-relaxed">
{`// Delete temporary file from computer
await fp.delete(null, 'C:\\\\temp\\\\unneeded.tmp');`}
              </pre>
            </div>

            {/* fp.notify */}
            <div className="bg-surface-3 border border-border p-5 rounded-2xl shadow-sm space-y-2">
              <h5 className="text-xs font-bold text-text-primary">6. Send alert messages to Slack/Discord</h5>
              <code className="text-[#00b857] font-mono font-bold text-xs block">await fp.notify(webhookUrl, message)</code>
              <p className="text-[11px] text-text-secondary leading-relaxed">
                Sends a chat message to a Slack or Discord channel. Useful for notifying your team when a backup is complete.
              </p>
              <pre className="bg-surface-2 p-3 rounded-xl text-[11px] font-mono text-text-primary overflow-x-auto leading-relaxed">
{`const url = 'https://discord.com/api/webhooks/...';
await fp.notify(url, '🎉 Macro Sync complete successfully!');`}
              </pre>
            </div>

            {/* fp.log */}
            <div className="bg-surface-3 border border-border p-5 rounded-2xl shadow-sm space-y-2">
              <h5 className="text-xs font-bold text-text-primary">7. Print status messages</h5>
              <code className="text-[#00b857] font-mono font-bold text-xs block">fp.log(message)</code>
              <p className="text-[11px] text-text-secondary leading-relaxed">
                Prints a text message to the black "Console Log Output" panel on the right side of the screen so you can track progress.
              </p>
              <pre className="bg-surface-2 p-3 rounded-xl text-[11px] font-mono text-text-primary overflow-x-auto leading-relaxed">
{`fp.log('Script is at step 3: copying files now...');`}
              </pre>
            </div>

            {/* fp.sleep */}
            <div className="bg-surface-3 border border-border p-5 rounded-2xl shadow-sm space-y-2">
              <h5 className="text-xs font-bold text-text-primary">8. Wait / Pause execution</h5>
              <code className="text-[#00b857] font-mono font-bold text-xs block">await fp.sleep(milliseconds)</code>
              <p className="text-[11px] text-text-secondary leading-relaxed">
                Tells the script to pause and wait for a specified number of milliseconds (1000 milliseconds = 1 second).
              </p>
              <pre className="bg-surface-2 p-3 rounded-xl text-[11px] font-mono text-text-primary overflow-x-auto leading-relaxed">
{`fp.log('Waiting 5 seconds...');
await fp.sleep(5000);`}
              </pre>
            </div>

            {/* fp.downloadUrl */}
            <div className="bg-surface-3 border border-border p-5 rounded-2xl shadow-sm space-y-2">
              <h5 className="text-xs font-bold text-text-primary">9. Download direct URL files</h5>
              <code className="text-[#00b857] font-mono font-bold text-xs block">await fp.downloadUrl(url, destDrive, destPath)</code>
              <p className="text-[11px] text-text-secondary leading-relaxed">
                Downloads files directly from a public web URL into the local or remote target destination.
              </p>
              <pre className="bg-surface-2 p-3 rounded-xl text-[11px] font-mono text-text-primary overflow-x-auto leading-relaxed">
{`await fp.downloadUrl("https://example.com/data.zip", null, "C:\\\\temp");`}
              </pre>
            </div>

            {/* fp.mkdir */}
            <div className="bg-surface-3 border border-border p-5 rounded-2xl shadow-sm space-y-2">
              <h5 className="text-xs font-bold text-text-primary">10. Create a folder directory</h5>
              <code className="text-[#00b857] font-mono font-bold text-xs block">await fp.mkdir(drive, folderPath)</code>
              <p className="text-[11px] text-text-secondary leading-relaxed">
                Creates a new folder directory in the target workspace destination (local or remote).
              </p>
              <pre className="bg-surface-2 p-3 rounded-xl text-[11px] font-mono text-text-primary overflow-x-auto leading-relaxed">
{`await fp.mkdir("sftp-server", "/backups/today");`}
              </pre>
            </div>

            {/* fp.chmod */}
            <div className="bg-surface-3 border border-border p-5 rounded-2xl shadow-sm space-y-2">
              <h5 className="text-xs font-bold text-text-primary">11. Set folder permissions</h5>
              <code className="text-[#00b857] font-mono font-bold text-xs block">await fp.chmod(drive, path, permissions)</code>
              <p className="text-[11px] text-text-secondary leading-relaxed">
                Modifies file permissions on target local or remote files. Uses standard UNIX octals.
              </p>
              <pre className="bg-surface-2 p-3 rounded-xl text-[11px] font-mono text-text-primary overflow-x-auto leading-relaxed">
{`await fp.chmod("sftp-server", "/backups/script.sh", "755");`}
              </pre>
            </div>

            {/* fp.encrypt & decrypt */}
            <div className="bg-surface-3 border border-border p-5 rounded-2xl shadow-sm space-y-2">
              <h5 className="text-xs font-bold text-text-primary">12. Encrypt & Decrypt files (E2EE)</h5>
              <code className="text-[#00b857] font-mono font-bold text-xs block">await fp.encrypt(src, dest, pass) / decrypt(src, dest, pass)</code>
              <p className="text-[11px] text-text-secondary leading-relaxed">
                Encrypts or decrypts local files using FilePilot's AES-256 E2EE algorithm.
              </p>
              <pre className="bg-surface-2 p-3 rounded-xl text-[11px] font-mono text-text-primary overflow-x-auto leading-relaxed">
{`await fp.encrypt("C:\\\\temp\\\\raw.txt", "C:\\\\temp\\\\raw.enc", "pass123");`}
              </pre>
            </div>

            {/* fp.ssh */}
            <div className="bg-surface-3 border border-border p-5 rounded-2xl shadow-sm space-y-2 col-span-1 md:col-span-2">
              <h5 className="text-xs font-bold text-text-primary">13. Execute SSH Shell command</h5>
              <code className="text-[#00b857] font-mono font-bold text-xs block">await fp.ssh(credentials, command)</code>
              <p className="text-[11px] text-text-secondary leading-relaxed">
                Connects to a remote server using SSH and runs a command, returning the stdout console output.
              </p>
              <pre className="bg-surface-2 p-3 rounded-xl text-[11px] font-mono text-text-primary overflow-x-auto leading-relaxed">
{`const output = await fp.ssh({ host: "10.0.0.5", username: "admin", password: "pwd" }, "ls -la");
fp.log("SSH output: " + output);`}
              </pre>
            </div>

            {/* fp.toast */}
            <div className="bg-surface-3 border border-border p-5 rounded-2xl shadow-sm space-y-2 col-span-1 md:col-span-2">
              <h5 className="text-xs font-bold text-text-primary">14. Trigger Toast alert notification</h5>
              <code className="text-[#00b857] font-mono font-bold text-xs block">fp.toast(message, type)</code>
              <p className="text-[11px] text-text-secondary leading-relaxed">
                Triggers a premium, in-app toast notification alert in the main workspace view. Types include 'info', 'success', 'warning', and 'error'.
              </p>
              <pre className="bg-surface-2 p-3 rounded-xl text-[11px] font-mono text-text-primary overflow-x-auto leading-relaxed">
{`fp.toast("Backup transfer successfully completed!", "success");`}
              </pre>
            </div>

          </div>

        </div>

      </div>
    </div>
  );
}
