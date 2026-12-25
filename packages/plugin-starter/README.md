# FilePilot plugin starter

A working [FilePilot](https://github.com/abhibagul/filepilot-ftp-client) plugin to start from: a workflow step, a command for files and a file preview, with editor help, tests and a release workflow.

Click **Use this template** on GitHub (or copy this folder), then:

```sh
npm install        # editor help and the type check; the plugin itself needs nothing
npm test           # runs the plugin as FilePilot does, against files in memory
npm run check      # type-checks index.js, then checks manifest.json and the permissions it uses
npm run preview    # preview/<panel>.html: your panels as FilePilot draws them, dark and light
```

## Start from another kind

`templates/` holds the other kinds of plugin FilePilot's **New plugin…** makes (FilePilot 0.9.1). Copy a template's `manifest.json` and `index.js` over these to start from it:

| Template | What it is |
| --- | --- |
| `panel` | A side panel and a tab built from the plugin kit: a long list, a dialog, a menu, notes kept with `FilePilotAPI.storage` |
| `service` | A console for a service over the network (`FilePilotAPI.net`, the `sockets` permission), directly or through a saved SSH server |
| `connection` | A connection type: its files in FilePilot's file pane |
| `preview` | A preview of `.csv` files |
| `blank` | `manifest.json` and an empty `index.js` |

`test/templates.test.mjs` runs each of them.

## Try it in FilePilot

1. In FilePilot, open **Plugins** in the sidebar, click **⋯ → Load a plugin folder…** and choose this folder.
2. FilePilot runs the plugin from there and reloads it every time you save `index.js` or `manifest.json`. Click it in the Plugins view: its page has its **Settings** and **Log**.
3. Right-click a `.txt` file for **Count words**, select a `.csv` file to see **Table** in the preview, and add **Count lines** to a workflow.

## Panels from the plugin kit

A panel's HTML gets FilePilot's look, and the kit's parts are drawn and wired by FilePilot (FilePilot 0.9.1): trees, long lists, charts, JSON, logs, dialogs, menus (also on right-click), popovers, fields that check themselves, chips, pagers, Markdown, files dropped on the panel. **Plugins → ⋯ → Plugin kit** in FilePilot shows each one live, with its code. `npm run preview` draws your panels with the same kit (`scripts/kit.js`) in a browser, without FilePilot; set the data they are drawn with in `OPTIONS` in `scripts/preview.mjs`.

## Make it yours

- `manifest.json` says what the plugin adds (`contributes`) and what it may do (`permissions`). Change `id` to something only yours, e.g. `com.yourname.backup-tools`, and `name`, `description` and `author`. Your editor checks the file as you type (its `$schema`).
- `index.js` is the code. It runs in a sandbox with `FilePilotAPI` and nothing else: no `require`, no `import`, no file system; it uses only the files a step or command is given. With the `network` permission it can make web requests with `FilePilotAPI.http`.
- `test/plugin.test.mjs` shows how to test steps, commands and previews; `test/harness.test.mjs` shows settings, panels (drawing them and clicking their buttons) and connection types (listing, uploading, downloading, renaming), on the small plugin in `test/fixtures/everything`. `test/harness.mjs` applies FilePilot's rules: a read without `files:read`, or of a file the step was not given, fails as it would in FilePilot, and so do listings without a full `path`, previews that do not return HTML, or a manifest that lists something the code does not register.

Permissions: `network` (web requests), `files:read` (read the files it is given), `files:write` (save files next to them), `ssh` (run commands on the server it is given; the user allows it once per server), `sockets` (network connections in any protocol), `database`, `programs`, `proxy`, `uploads`, `git`. Ask only for what you use, and say why in `permission_reasons`: users read both before installing. `npm run check` tells you which you ask for but never use, and which you use without asking.

While you develop, the plugin's page in FilePilot has an **Inspector**: every call it makes, how long it took, and for one that failed, why and which line of your code made it.

The API and every manifest field are described in FilePilot's plugin guide (**Plugins → ⋯ → Plugin guide**), and in [filepilot-plugin-types](https://github.com/abhibagul/filepilot-ftp-client/tree/main/packages/plugin-types).

## Release

```sh
npm run package    # dist/<id>-<version>.zip and its catalogue entry
```

Raise `version` in `manifest.json` for every release. Push a tag `v<version>` (for example `v0.1.0`): the **Release** workflow tests the plugin, makes the zip and attaches it to a GitHub release with its SHA-256 and catalogue entry.

Users can then unzip it and install the folder (**Plugins → ⋯ → Install from a folder…**). To list it in FilePilot's plugin store, open a pull request adding the catalogue entry to `registry.json` in [filepilot-plugins](https://github.com/abhibagul/filepilot-plugins).

## License

MIT (see LICENSE). Change it if you like: it is your plugin.
