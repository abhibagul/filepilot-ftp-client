// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { decodeBytes, parseCsv, parseImportFile, parseSshConfig } from './siteImport';

const utf16le = (s: string, bom: boolean) => {
  const out: number[] = bom ? [0xff, 0xfe] : [];
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    out.push(c & 0xff, c >> 8);
  }
  return new Uint8Array(out);
};

describe('reading exported files', () => {
  it('decodes UTF-8, UTF-16 and old Windows text', () => {
    expect(decodeBytes(new TextEncoder().encode('Grüße'))).toBe('Grüße');
    expect(decodeBytes(new Uint8Array([0xef, 0xbb, 0xbf, 0x41]))).toBe('A');
    expect(decodeBytes(utf16le('[Sessions\\x]', true))).toBe('[Sessions\\x]');
    expect(decodeBytes(utf16le('REGEDIT4', false))).toBe('REGEDIT4');
    // "Café" in windows-1252 is not valid UTF-8.
    expect(decodeBytes(new Uint8Array([0x43, 0x61, 0x66, 0xe9]))).toBe('Café');
  });

  it('reads a CSV list with any separator', () => {
    const sites = parseCsv('name;host;protocol;port;username\nShop;shop.example.com;sftp;2222;deploy\nOld;ftp.example.org;;;\n');
    expect(sites.map((s) => [s.name, s.protocol, s.port, s.username])).toEqual([
      ['Shop', 'sftp', 2222, 'deploy'],
      ['Old', 'ftp', 21, undefined],
    ]);
    expect(() => parseCsv('name,server_name\nx,y')).toThrow(/host/);
  });

  it('marks protocols it cannot connect to', () => {
    const [site] = parseCsv('host,protocol\nexample.com,gopher');
    expect(site.protocol).toBeNull();
    expect(site.unsupported).toMatch(/gopher/);
  });

  it('recognises FileZilla site manager files', () => {
    const xml = `<?xml version="1.0"?>
<FileZilla3><Servers><Folder>Clients
  <Server><Host>sftp.example.com</Host><Port>22</Port><Protocol>1</Protocol><Type>0</Type><User>me</User><Logontype>1</Logontype><Pass encoding="base64">c2VjcmV0</Pass><Name>Client A</Name></Server>
</Folder></Servers></FileZilla3>`;
    const res = parseImportFile(xml, 'sitemanager.xml');
    expect(res.format).toBe('FileZilla');
    expect(res.sites).toHaveLength(1);
    expect(res.sites[0]).toMatchObject({ name: 'Client A', host: 'sftp.example.com', protocol: 'sftp', username: 'me', password: 'secret', folder: 'Clients' });
  });

  it('rejects formats it does not know', () => {
    expect(() => parseImportFile('<html></html>', 'page.html')).toThrow(/unknown XML/);
    expect(() => parseImportFile('hello', 'notes.bin')).toThrow(/not a supported format/);
  });
});

describe('locked passwords', () => {
  it('keeps FileZilla master-password entries for unlocking', () => {
    const xml = `<?xml version="1.0"?>
<FileZilla3><Servers>
  <Server><Host>ftp.example.com</Host><Protocol>0</Protocol><User>bob</User><Logontype>1</Logontype><Pass encoding="crypt" pubkey="UFVCS0VZ">Q0lQSEVS</Pass><Name>Locked</Name></Server>
</Servers></FileZilla3>`;
    const [site] = parseImportFile(xml, 'sitemanager.xml').sites;
    expect(site.password).toBeUndefined();
    expect(site.locked).toEqual({ kind: 'filezilla', pubkey: 'UFVCS0VZ', data: 'Q0lQSEVS' });
  });

  it('keeps WinSCP master-password entries, decodes the others', () => {
    const ini = [
      '[Sessions\\Strong]',
      'HostName=a.example.com',
      'UserName=u',
      'Password=A35D0011223344',
      '[Sessions\\Plain]',
      'HostName=b.example.com',
      'UserName=u',
    ].join('\n');
    const sites = parseImportFile(ini, 'WinSCP.ini').sites;
    expect(sites[0].locked).toEqual({ kind: 'winscp', value: 'A35D0011223344' });
    expect(sites[1].locked).toBeUndefined();
  });

  it('keeps SecureFX encrypted passwords (V2 preferred over V1)', () => {
    const ini = [
      'S:"Hostname"=files.example.com',
      'S:"Protocol Name"=SFTP',
      'S:"Username"=me',
      'S:"Password"=u0011aabb',
      'S:"Password V2"=03:00112233',
    ].join('\n');
    const [site] = parseImportFile(ini, 'Files.ini').sites;
    expect(site.locked).toEqual({ kind: 'securefx_v2', value: '03:00112233' });
  });

  it('asks the system store for Cyberduck passwords', () => {
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Protocol</key><string>sftp</string>
<key>Hostname</key><string>duck.example.com</string>
<key>Port</key><string>2200</string>
<key>Username</key><string>quack</string>
<key>Nickname</key><string>Duck</string>
</dict></plist>`;
    const [site] = parseImportFile(plist, 'Duck.duck').sites;
    expect(site.locked).toEqual({ kind: 'cyberduck', protocol: 'sftp', host: 'duck.example.com', port: 2200, user: 'quack' });
  });
});

describe('ssh config', () => {
  const config = `
# personal
Host web prod-web
  HostName 203.0.113.10
  User deploy
  Port 2222
  IdentityFile ~/.ssh/web_ed25519

Host db
  HostName db.internal
  ProxyJump admin@bastion.example.com:2200

Host *.example.com !skip.example.com
  User ops

Host *
  User me
  IdentityFile ~/.ssh/id_ed25519
`;
  it('lists named hosts with settings from matching blocks', () => {
    const sites = parseSshConfig(config, '/home/me');
    expect(sites.map((s) => s.name)).toEqual(['web', 'prod-web', 'db']);
    expect(sites[0]).toMatchObject({ protocol: 'sftp', host: '203.0.113.10', port: 2222, username: 'deploy', keyFile: '/home/me/.ssh/web_ed25519' });
    // "Host *" fills in what db leaves out; first value wins.
    expect(sites[2]).toMatchObject({ host: 'db.internal', port: 22, username: 'me', keyFile: '/home/me/.ssh/id_ed25519' });
    expect(sites[2].options).toMatchObject({ jump_host: 'bastion.example.com', jump_port: '2200', jump_username: 'admin' });
  });

  it('is recognised as an import file', () => {
    expect(parseImportFile(config, 'config').format).toBe('SSH config');
  });
});
