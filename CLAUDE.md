# CLAUDE.md

Live Radio, an internet radio plugin for Vibo (the host app, `outcast1000/vibo`). The plugin is `index.js` plus `manifest.json`; nothing else ships in the release zip. The plugin API is documented in the host repo's `.claude/rules/plugins.md`.

## Code rules

- `index.js` has no bundler: the host evaluates it with `new Function` in a Web Worker. Write ES5 style (`var`, `function`) plus `async` / `await`. No `fetch`, `window` or DOM: use `api.*`. The test harness makes the forbidden globals throw.
- Pure functions come first, then state, then what touches `api`. Export a pure function as `_name` at the bottom to test it.
- The view is redrawn whole by `render()`. An input's typing handler must not call it.
- An answer that arrives late must not overwrite newer state: check `seq` (or the state object) after every `await`.
- Every `catch` logs with `console.error` and says what failed. Tell the user when it was their action.
- Feature-detect any host API newer than `minAppVersion`.
- What the radio service or Radio Browser is sent is a promise in the README ("What leaves your computer"). Change both together.
- User-visible changes go in `CHANGELOG.md` under `## Unreleased`.

## Issue workflow (/issue)

- **Read first:** this file, the README, and the host's `plugins.md` sections for the APIs the issue touches. The radio service is `outcast1000/viboplr-radio-api`.
- **Setup:** none; there are no dependencies.
- **Rules easy to miss:** the code rules above; a new permission needs a `permissionReasons` line and a README row, and one only some users need goes in `optionalPermissions`; a new assistant tool or shelf is declared in `manifest.json` too; don't bump the version in a feature PR.
- **Gate:** `node --test`. CI runs the same on every push and PR.
- **Manual checks (in Vibo, with this folder as the dev plugin folder):** how the view and dialogs look, permission prompts, Home shelves, menus on a playing station, and anything that plays.
- **Risks:** permissions; what leaves the computer; request counts to the radio service (60 a minute); saved favorites, which sync between devices on different plugin versions; the oldest Vibo version supported (`minAppVersion`).
