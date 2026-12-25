// The plugin kit on its own (src/components/plugins/kitStandalone.ts) for the starter's `npm run preview`:
// packages/plugin-starter/scripts/kit.js, the global FilePilotKit. Run after changing the kit's parts or look.
import { build } from 'esbuild';

await build({
  entryPoints: ['src/components/plugins/kitStandalone.ts'],
  outfile: 'packages/plugin-starter/scripts/kit.js',
  bundle: true,
  format: 'iife',
  globalName: 'FilePilotKit',
  minify: true,
  legalComments: 'none',
  target: 'es2022',
  define: { 'process.env.NODE_ENV': '"production"' },
  banner: { js: '// FilePilot plugin kit, for previews outside FilePilot. Made by `npm run build:kit` in the FilePilot repository: do not edit.' },
  logLevel: 'warning',
});
console.log('packages/plugin-starter/scripts/kit.js');
