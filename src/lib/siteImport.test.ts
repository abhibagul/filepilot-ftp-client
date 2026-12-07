// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { decodeBytes, parseCsv, parseImportFile } from './siteImport';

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
