# FilePilot plugin starter

A working [FilePilot](https://github.com/abhibagul/filepilot-ftp-client) plugin to start from: a workflow step, a command for files and a file preview, with editor help, tests and a release workflow.

Click **Use this template** on GitHub (or copy this folder), then:

```sh
npm install        # editor help and the type check; the plugin itself needs nothing
npm test           # runs the plugin as FilePilot does, against files in memory
npm run check      # type-checks index.js against the FilePilot API
```

## Try it in FilePilot

1. In FilePilot, open **Plugins** in the sidebar, click **⋯ → Load a plugin folder…** and choose this folder.
2. FilePilot runs the plugin from there and reloads it every time you save `index.js` or `manifest.json`. Click it in the Plugins view: its page has its **Settings** and **Log**.
3. Right-click a `.txt` file for **Count words**, select a `.csv` file to see **Table** in the preview, and add **Count lines** to a workflow.

## Make it yours

- `manifest.json` says what the plugin adds (`contributes`) and what it may do (`permissions`). Change `id` to something only yours, e.g. `com.yourname.backup-tools`, and `name`, `description` and `author`. Your editor checks the file as you type (its `$schema`).
- `index.js` is the code. It runs in a sandbox with `FilePilotAPI` and nothing else: no `require`, no `import`, no file system; it uses only the files a step or command is given. With the `network` permission it can make web requests with `FilePilotAPI.http`.
- `test/plugin.test.mjs` shows how to test steps, commands and previews; `test/harness.test.mjs` shows settings, panels (drawing them and clicking their buttons) and connection types (listing, uploading, downloading, renaming), on the small plugin in `test/fixtures/everything`. `test/harness.mjs` applies FilePilot's rules: a read without `files:read`, or of a file the step was not given, fails as it would in FilePilot, and so do listings without a full `path`, previews that do not return HTML, or a manifest that lists something the code does not register.

Permissions: `network` (web requests), `files:read` (read the files it is given), `files:write` (save files next to them), `ssh` (run commands on the server it is given; the user allows it once per server). Ask only for what you use: users see them before installing.

The API and every manifest field are described in FilePilot's plugin guide (**Plugins → ⋯ → Plugin guide**), and in [filepilot-plugin-types](https://github.com/abhibagul/filepilot-ftp-client/tree/main/packages/plugin-types).

## Release

```sh
npm run package    # dist/<id>-<version>.zip and its catalogue entry
```

Raise `version` in `manifest.json` for every release. Push a tag `v<version>` (for example `v0.1.0`): the **Release** workflow tests the plugin, makes the zip and attaches it to a GitHub release with its SHA-256 and catalogue entry.

Users can then unzip it and install the folder (**Plugins → ⋯ → Install from a folder…**). To list it in FilePilot's plugin store, open a pull request adding the catalogue entry to `registry.json` in [filepilot-plugins](https://github.com/abhibagul/filepilot-plugins).

## License

MIT (see LICENSE). Change it if you like: it is your plugin.
