# Plugins that are ready for real use: plan

Status: started 2026-12-20, after 0.6.0 was published. App branch
`release-0.7`; plugins in `filepilot-plugins`. Pushing and publishing wait
for your OK.

Decided: no new plugins yet. First the app gives plugins what a finished
plugin needs, then the four existing plugins (Cloudflare, Image tools,
Slack/Teams/Discord, WordPress helper) are reworked until they are right.

## Where they stand (1.0.0)

- They work, but they look unfinished: a generic icon, settings that are
  bare text boxes, no way to test them, results as one line in a toast.
- Plugin panels are always white, also in the dark theme, and have no
  styles of their own: every plugin would have to draw its own buttons.
- Secrets typed into plugin settings (API tokens, webhook addresses) are
  stored in plain text in the settings database.
- A command cannot ask anything before it runs (Image tools has fixed sizes)
  and cannot show progress (resizing 200 pictures shows nothing until done).

## Stage 1: what the app gives plugins (FilePilot 0.7.0)

1. **Panels in the app's look.** Panels follow the theme (light and dark)
   and get a small kit of ready parts by class name: cards, buttons
   (primary, quiet, danger), fields with a label and a hint, badges and
   status lights, a figure with its label, tables, lists, an empty state,
   notices, a progress bar. Icons by name: `<i data-icon="Cloud"></i>`.
   A clicked button shows that it is working until the panel answers.
2. **The plugin's own icon**: `"icon": "icon.svg"` (or .png) in the
   manifest, shown in the sidebar, the catalogue and the plugin's page. The
   catalogue carries it too, so plugins not installed yet show it.
3. **Settings that guide.** A setting can have a hint under it, a
   placeholder, a link ("Create a token"), a choice list (also filled by the
   plugin, e.g. your Cloudflare sites), and can be required. A plugin can
   offer **Test**: the settings page then has a Test button that says what
   worked or what to fix. Plugins whose required settings are empty say
   "Finish setting up" on their page and in the sidebar.
4. **Secrets in the keychain.** Settings of type password are kept in the
   system keychain, encrypted with the master password when there is one,
   like connection passwords. Existing ones move there on first start.
5. **Commands that ask and report.** A command can ask before it runs
   (`ctx.ask(...)`: a small form with the same field kinds as workflow
   steps), show progress (`ctx.progress(done, total, text)`, with Stop),
   and end with a proper result: a title, figures, a list of details,
   a link (shown in a result window instead of a one-line toast).
6. **The API and its docs**: `filepilot-plugin-types` 0.7.0, the plugin
   guide, the starter plugin and its tests use all of the above.

Done when: a test plugin uses every part, in both themes; unit tests cover
the kit, settings, secrets and the new context calls; CI is green.

## Stage 2: the four plugins, reworked (1.1.0, needs FilePilot 0.7.0)

**Cloudflare**
- Setup: paste a token (link to create one with the right permission),
  Test shows which account and sites it can reach.
- Sites: your Cloudflare sites listed from the token; for each, its address
  and the server folder it is served from, so right-click → clear cache
  finds the right site by itself (several sites, not one).
- A panel: each site with its status, Clear everything (asks first), clear
  chosen addresses, and the last clears with when and how many.

**Image tools**
- Right-click → Resize or convert… asks the size, format, quality and name
  first (with presets: Web, Thumbnail, WebP), remembers the last choice.
- Progress with Stop for many pictures; the result says how much smaller
  (12 pictures, 8.4 MB → 2.1 MB, 75% smaller) and lists any that failed.

**Slack, Teams and Discord**
- Named channels ("Deploys", "Alerts") per service, each with a Send test
  message button; steps pick a channel from a list.
- Messages with facts (Server, Files, Time) and a link button, well-formed
  on all three services; clear messages for wrong or removed webhooks.

**WordPress helper**
- Checks first: is WP-CLI there (and how to get it if not), is this a
  WordPress folder, and says so plainly.
- Status in a result window: WordPress version, updates for core, plugins
  and themes, maintenance mode, database size.
- Back up the database next to the site with the date, or download it;
  maintenance mode on and off; clear caches; all also as workflow steps.

For each: an icon, a README with pictures of what it adds, tests in
`scripts/test-plugins.mjs`, and the real-service checklist in TESTING.md
gone through.

## Order

1. Stage 1 in the app, with a preview test plugin. Checks, commit.
2. Each plugin in turn, tried in the app (preview and real build).
3. You check the plugins against your real accounts (TESTING.md).
4. FilePilot 0.7.0 released, then the plugins' 1.1.0 in the catalogue.

## Progress

- [ ] Stage 1: panels kit, icons, settings, secrets, ask/progress/result, docs
- [ ] Cloudflare 1.1.0
- [ ] Image tools 1.1.0
- [ ] Slack, Teams and Discord 1.1.0
- [ ] WordPress helper 1.1.0
- [ ] Your check against real accounts; 0.7.0 and the plugins released
