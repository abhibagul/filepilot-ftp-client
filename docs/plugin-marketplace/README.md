# FilePilot plugin catalogue

FilePilot's **Plugins** view (in the sidebar) shows a catalogue of plugins and can install and update them. The catalogue is a single file, `registry.json`, in a GitHub repository. Plugin authors add their plugin with a pull request; maintainers review it and merge.

This folder is a template for that repository. Copy it into a new repository (FilePilot expects `abhibagul/filepilot-plugins` by default; users can point Settings at another catalogue URL).

```
filepilot-plugins/
├── registry.json                     ← the catalogue FilePilot reads
├── scripts/validate-registry.mjs     ← checks every entry
└── .github/workflows/validate.yml    ← runs the check on each pull request
```

FilePilot reads `https://raw.githubusercontent.com/abhibagul/filepilot-plugins/main/registry.json`.

## The catalogue format

```json
{
  "schema": 1,
  "plugins": [
    {
      "id": "com.example.backblaze-tools",
      "name": "Backblaze tools",
      "version": "1.2.0",
      "description": "Lifecycle rules and hidden-file cleanup for B2 buckets.",
      "author": "Jane Doe",
      "homepage": "https://github.com/janedoe/filepilot-backblaze-tools",
      "download": "https://github.com/janedoe/filepilot-backblaze-tools/releases/download/v1.2.0/plugin.zip",
      "sha256": "9f2c…64 hex characters…",
      "tags": ["cloud", "panel"],
      "min_app_version": "0.1.2",
      "permissions": ["network"],
      "verified": false
    }
  ]
}
```

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Must equal `id` in the plugin's `manifest.json`. Letters, digits, `.`, `_`, `-` only. |
| `name`, `version` | yes | Shown in the catalogue. FilePilot offers an update when `version` is higher than the installed one. |
| `download` | yes | An `https://` link to a zip of the plugin, normally a GitHub release asset. |
| `sha256` | yes | SHA-256 of that zip. FilePilot refuses to install a download that does not match. |
| `description`, `author`, `homepage`, `tags` | no | Shown in the catalogue; `homepage` gets a "Source" link. |
| `min_app_version` | no | Older FilePilot versions show the plugin but do not install it. |
| `permissions` | no | Must list every entry of `permissions` in the plugin's `manifest.json` (today only `"network"`). Shown to the user before installing; a download asking for more is refused. |
| `verified` | no | Set by maintainers only, after reviewing the code of that exact version. |

Entries without a valid `id`, `name`, https `download` or 64-character `sha256` are ignored by FilePilot.

## What FilePilot does when you click Install

1. Downloads the zip (https only, 25 MB at most).
2. Checks its SHA-256 against the catalogue. A different file is never installed.
3. Unpacks it into a temporary folder, rejecting paths that would leave that folder and archives that unpack to more than 100 MB.
4. Finds `manifest.json` at the top of the zip, or inside its only folder.
5. Checks that the manifest's `id` is the one the catalogue promised, and that the manifest asks for no permission the catalogue does not list.
6. Replaces any older version in the plugins folder and reloads plugins.

Before installing, FilePilot tells the user whether the plugin was reviewed and which permissions it asks for.

## What a plugin can do

Each plugin runs in its own isolated worker. It has no access to the FilePilot window, saved connections, passwords, other plugins or local files. It can only:

- add the connection type its manifest declares (`protocol`), and see the files the user opens through it;
- add the panels its manifest declares (`panels`); their HTML is cleaned of scripts, frames and forms before it is shown;
- keep its own settings and show notifications;
- connect to the internet, only with the `"network"` permission.

## Publishing a plugin (for authors)

1. Build your plugin folder: `manifest.json` plus its entry script. See the plugin guide in FilePilot (*Plugins → ⋯ → Plugin guide*).
2. Zip the folder and attach the zip to a GitHub release of your repository.
3. Compute its checksum:
   - macOS/Linux: `shasum -a 256 plugin.zip`
   - Windows: `Get-FileHash plugin.zip -Algorithm SHA256`
4. Open a pull request adding your entry to `registry.json`. Use a new `version` and `sha256` for every release, because a changed zip under the same hash is refused.

The `validate` check must pass before a pull request can be merged.

## Reviewing (for maintainers)

- The check confirms the download works, the hash matches and the manifest id is right.
- To mark an entry `"verified": true`, read the plugin's code for that exact zip. Look for network calls to unexpected hosts (especially sending what users type into its settings or panels), and obfuscated code.
- A new version of a verified plugin is a new review. Leave `verified` false until it has been reviewed.
