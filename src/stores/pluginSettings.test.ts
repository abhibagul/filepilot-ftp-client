// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

const saved: Record<string, string> = { 'plugin:p1:zone': 'abc' };
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args: { key: string }) => (cmd === 'get_setting' ? (saved[args.key] ?? null) : null)),
}));

vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

import { handlePluginCall, usePluginStore } from './pluginStore';

describe('plugin settings', () => {
  it('give the saved value, else the default the settings form shows, else null', async () => {
    usePluginStore.setState({
      registeredSettings: [
        { pluginId: 'p1', key: 'zone', label: 'Zone', type: 'text', default: 'z0' },
        { pluginId: 'p1', key: 'quality', label: 'Quality', type: 'number', default: 80 },
        { pluginId: 'p2', key: 'quality', label: 'Quality', type: 'number', default: 5 },
      ],
    });
    expect(await handlePluginCall('p1', 'P1', 'getSetting', ['zone'])).toBe('abc');
    expect(await handlePluginCall('p1', 'P1', 'getSetting', ['quality'])).toBe('80');
    expect(await handlePluginCall('p1', 'P1', 'getSetting', ['nothing'])).toBeNull();
  });
});
