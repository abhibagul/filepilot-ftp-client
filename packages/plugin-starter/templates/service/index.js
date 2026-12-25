// @ts-check
// My plugin: a FilePilot plugin.
// Talks to a service over the network in its own protocol (FilePilotAPI.net, the "sockets" permission): here,
// one that answers lines (Redis, SMTP, a game server, your own app). A side panel to connect, a console to send
// lines, the answers as a log. Through a saved SSH server too, for a service only that server reaches.
// FilePilot reloads it every time you save this file.

/** @type {NetSocket | null} */
let sock = null;
/** @type {Array<{ text: string, level?: 'error' | 'warn' | 'info' | 'debug', time?: string }>} */
const lines = [];
const time = () => new Date().toLocaleTimeString();

/** What came within a moment: the lines a service answers with. */
async function readAnswer() {
  if (!sock) return;
  const bytes = await sock.read({ timeout: 1500 });
  if (bytes === null) {
    lines.push({ text: 'The service closed the connection', level: 'warn', time: time() });
    sock = null;
    return;
  }
  for (const l of new TextDecoder().decode(bytes).split(/\r?\n/).filter(Boolean)) lines.push({ text: l, time: time() });
}

FilePilotAPI.registerPanel('main', {
  title: 'Service',
  icon: 'Network',
  async render() {
    const servers = (await FilePilotAPI.net?.servers()) ?? [];
    const via = await FilePilotAPI.storage?.get('via', '');
    const form = sock
      ? `<div class="fp-row"><span class="fp-dot ok"></span><b>${sock.remote}</b><span class="fp-spacer"></span><button class="small" data-action="close">Close</button></div>
         <div class="fp-row nowrap"><input name="line" placeholder="PING" data-submit="send" data-autofocus><button class="primary" data-action="send">Send</button></div>`
      : `<div class="fp-stack" data-form>
          <label class="fp-field"><span>Reach it</span><select name="via"><option value="">Directly from this computer</option>${servers.map((s) => `<option value="${s.id}" ${s.id === via ? 'selected' : ''}>Through ${s.name} (SSH)</option>`).join('')}</select></label>
          <div class="fp-row nowrap"><label class="fp-field" style="flex:1"><span>Host</span><input name="host" data-required value="${(await FilePilotAPI.storage?.get('host', '')) ?? ''}" placeholder="127.0.0.1"></label>
          <label class="fp-field" style="width:90px"><span>Port</span><input name="port" data-required data-min="1" data-max="65535" value="${(await FilePilotAPI.storage?.get('port', '6379')) ?? ''}"></label></div>
          <label class="fp-check"><input type="checkbox" name="tls"> TLS</label>
          <button class="primary" data-action="connect">Connect</button></div>`;
    return { html: `${form}<fp-log data-log="out" data-tools data-height="320" data-empty="Answers show here"></fp-log>`, logs: { out: lines } };
  },
  async onAction(action, values) {
    try {
      if (action === 'connect') {
        await FilePilotAPI.storage?.set('host', values.host);
        await FilePilotAPI.storage?.set('port', values.port);
        await FilePilotAPI.storage?.set('via', values.via);
        if (!FilePilotAPI.net) throw new Error('This needs FilePilot 0.9.1 or later');
        sock = await FilePilotAPI.net.connect({ host: values.host, port: Number(values.port), tls: values.tls === true, via: values.via || undefined });
        lines.push({ text: `Connected to ${sock.remote}${sock.tls ? ' (TLS)' : ''}`, level: 'info', time: time() });
        await readAnswer();
      } else if (action === 'send' && sock && values.line) {
        lines.push({ text: `> ${values.line}`, level: 'debug', time: time() });
        await sock.write(`${values.line}\r\n`);
        await readAnswer();
      } else if (action === 'close' && sock) {
        await sock.close();
        sock = null;
        lines.push({ text: 'Closed', time: time() });
      }
    } catch (err) {
      lines.push({ text: String((err && /** @type {Error} */ (err).message) || err), level: 'error', time: time() });
    }
  },
});
