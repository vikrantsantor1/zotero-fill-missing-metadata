# Contributing

Bug reports and small, focused pull requests are welcome. By taking part you agree to the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Before you open a pull request

- Run `node test.js`. Add a check there for new logic.
- Try the built plugin in a **separate Zotero profile** with a test library, not your own.
- Never commit API keys, e-mail addresses, library data, PDFs or `fill-metadata-*.json` files.
- No new dependencies. Keep changes small.

## Rules a change must keep

- Only empty fields are written, and items are never deleted.
- A wrong value is worse than an empty one: match by DOI, check titles.
- Respect each service's pace and terms. No sources that distribute copies without permission, and
  no getting around bot checks or paywalls.

## Code layout

| Path | What it holds |
|---|---|
| `src/core.js` | matching, safety rules and the lookup engine; plain JavaScript, tested with Node |
| `src/zotero.js` | reading and writing items, background filling |
| `src/content/` | the window and the settings page |
| `src/bootstrap.js` | start-up and menus |

## Making a release

1. Set the version in `src/manifest.json` and commit.
2. `./build.sh GITHUB-USER` writes the `.xpi` and `dist/update.json`, pointing automatic updates at
   that account's releases.
3. Create a release tagged `v<version>` and attach both files.
