import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PLUGIN_TYPES, TEMPLATES, starterFiles } from './pluginStarter';
import vm from 'node:vm';
import { buildWorkerSource } from './pluginHost';
import { checkContributions, COMMAND_PLACES, PERMISSIONS } from './pluginContributions';
import { STEP_GROUPS } from './workflows/catalog';

const schema = JSON.parse(readFileSync('packages/plugin-types/manifest.schema.json', 'utf8'));
const template = JSON.parse(readFileSync('packages/plugin-starter/manifest.json', 'utf8'));

describe('plugin author kit', () => {
  it('"New plugin…" makes the starter repository\'s plugin, under its own name', () => {
    const files = starterFiles('Word tools');
    const manifest = JSON.parse(files['manifest.json']);
    expect(manifest.id).toBe('local.word-tools');
    expect(manifest.name).toBe('Word tools');
    expect(manifest.contributes).toEqual(template.contributes);
    expect(manifest.permissions).toEqual(template.permissions);
    expect(checkContributions(manifest)).toEqual([]);
    expect(files['index.js']).toMatch(/^\/\/ Word tools: a FilePilot plugin\.$/m);
    expect(files['index.js']).toContain('filepilot-plugin.d.ts');
    expect(files['filepilot-plugin.d.ts']).toBe(readFileSync('packages/plugin-types/index.d.ts', 'utf8'));
    expect(JSON.parse(files['jsconfig.json']).files).toEqual(['index.js', 'filepilot-plugin.d.ts']);
  });

  it('every template makes a plugin that loads in the worker and registers what its manifest lists', () => {
    for (const t of TEMPLATES) {
      const files = starterFiles('Uptime checks', t.id, 'com.ada.uptime');
      const manifest = JSON.parse(files['manifest.json']);
      expect(manifest.id).toBe('com.ada.uptime');
      expect(manifest.name).toBe('Uptime checks');
      expect(checkContributions(manifest), t.id).toEqual([]);
      expect(files['index.js'], t.id).toMatch(/^\/\/ Uptime checks: a FilePilot plugin\.$/m);
      // Run as FilePilot runs it: what it registers.
      const messages: any[] = [];
      const ctx: Record<string, unknown> = { Uint8Array, Promise, Error, Object, JSON, String, Map, Set, Array, Number, Date, Math, TextEncoder, TextDecoder };
      ctx.self = ctx;
      ctx.postMessage = (m: unknown) => messages.push(m);
      vm.createContext(ctx);
      vm.runInContext(buildWorkerSource(files['index.js'], manifest.permissions ?? []), ctx);
      expect(messages.some((m) => m.type === 'ready'), `${t.id} loads`).toBe(true);
      for (const p of manifest.panels ?? []) expect(messages.some((m) => m.type === 'registerPanel' && m.id === p.id), `${t.id} panel ${p.id}`).toBe(true);
      if (manifest.protocol) expect(messages.some((m) => m.type === 'registerProtocol' && m.scheme === manifest.protocol.scheme)).toBe(true);
      for (const pv of manifest.contributes?.previews ?? []) expect(messages.some((m) => m.type === 'registerContribution' && m.kind === 'preview' && m.id === pv.id)).toBe(true);
    }
  });

  it('the code registers what the manifest lists', () => {
    const code = starterFiles('x')['index.js'];
    for (const [fn, list] of [
      ['registerStep', template.contributes.steps],
      ['registerCommand', template.contributes.commands],
      ['registerPreview', template.contributes.previews],
    ] as const) {
      for (const { id } of list) expect(code).toContain(`FilePilotAPI.${fn}('${id}'`);
    }
  });

  it('the manifest schema allows exactly what FilePilot accepts', () => {
    expect(schema.properties.permissions.items.enum).toEqual([...PERMISSIONS]);
    expect(schema.definitions.command.properties.where.items.enum).toEqual([...COMMAND_PLACES]);
    expect(schema.definitions.step.properties.group.enum).toEqual([...new Set([...STEP_GROUPS.map((g) => g.id), 'Plugins'])]);
    expect(schema.definitions.field.properties.type.enum).toEqual(['text', 'textarea', 'number', 'select', 'toggle', 'secret', 'location', 'connection']);
    // The starter points editors at it.
    expect(template.$schema).toBe(schema.$id);
  });

  it('the types describe every FilePilotAPI call the sandbox has', () => {
    const host = readFileSync('src/lib/pluginHost.ts', 'utf8');
    const api = host.slice(host.indexOf('const FilePilotAPI = Object.freeze({'), host.indexOf('self.FilePilotAPI = FilePilotAPI;'));
    const methods = [...api.matchAll(/^ {2}(\w+)\(/gm)].map((m) => m[1]);
    expect(methods.length).toBeGreaterThan(10);
    for (const m of methods) expect(PLUGIN_TYPES).toMatch(new RegExp(`^\\s+${m}\\(`, 'm'));
  });
});
