# Photoshoot fonts

247 curated open-font families (45 bundled for offline use), uploads, installed fonts and an online search. No runtime dependencies.

## Wiring it into the editor

The editor loads the font stylesheet and imports the library through `js/paint/extensions.js`. It awaits `prepareFonts(doc)` on open and refreshes faces after text or style changes. `mountFonts` previews the selected text without changing history. The agent can query `fontNames()` and resolve names with `fontStackFor(name)`.

## Host route

The sandbox keeps `connect-src 'none'`. The editor calls `configureFonts({request})` and sends each font action with a nested payload to keep the family ID separate from the message ID. Both Windows hosts forward those actions to `PhotoshootHost.font`. Only the application’s bundled host code handles downloads and installed-font discovery. Without this route, bundled, previously saved and uploaded fonts remain available.

## Storage

IndexedDB `margin-photoshoot-fonts`: `files` (downloads and uploads) and `meta` (favourites, recents, upload details). Documents store the CSS stack only, never font bytes.

## Updating the library

Edit `tools/curated.mjs`, then run `node native/margin-photoshoot/js/fonts/tools/build-catalog.mjs`. Versions stay pinned unless `--update` is given. It rewrites `catalog.js`, `assets/fonts/manifest.json`, the bundled files and their licence texts.

## Tests

`node --test photoshoot-fonts.test.mjs photoshoot-fonts-electron.test.mjs`. The second needs `electron` and `playwright`; in a worktree set `NEBULA_DEPS` to a checkout that has them, otherwise it is skipped.
