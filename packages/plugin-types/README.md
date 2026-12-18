# filepilot-plugin-types

Editor help for [FilePilot](https://github.com/abhibagul/filepilot-ftp-client) plugins:

- `index.d.ts`: the `FilePilotAPI` object your plugin's `index.js` is given, and what steps, commands, previews, panels and connection types receive and return.
- `manifest.schema.json`: the JSON Schema of `manifest.json`, so your editor checks it and completes it as you type.

The quickest start is the [plugin starter](https://github.com/abhibagul/filepilot-plugin-starter), which has both set up. By hand:

```sh
npm install --save-dev filepilot-plugin-types
```

`jsconfig.json` next to `index.js`:

```json
{
  "compilerOptions": { "checkJs": true, "noEmit": true, "target": "ES2022", "lib": ["ES2022", "WebWorker"], "types": ["filepilot-plugin-types"] },
  "files": ["index.js"]
}
```

In `manifest.json`:

```json
{
  "$schema": "https://raw.githubusercontent.com/abhibagul/filepilot-ftp-client/main/packages/plugin-types/manifest.schema.json",
  "id": "com.example.my-plugin"
}
```

Plugins are plain JavaScript run in a sandbox: there is no `import` at run time, so these are types only. Without npm, FilePilot's **New plugin…** writes the same types as `filepilot-plugin.d.ts` into the new plugin's folder.

The version follows FilePilot's: `0.5.x` describes the API of FilePilot 0.5. The guide is in FilePilot under **Plugins (sidebar) → ⋯ → Plugin guide**.
