# agent-kit

The code that [Crew Room](https://github.com/Cassius2584/crew-room) and [Tutor](https://github.com/Cassius2584/tutor) share, kept in one place so the two copies can't drift. Two parts: plain JS modules the apps inline at build time (`core/`), and a Python voice helper (`voice/`).

## What's in `core/`

| Module | What it is |
|---|---|
| `sessions` | Kept-session bookkeeping: the past-sessions list, what a discard removes, the recap for an agent that lost its memory. Pure functions |
| `floor` | The floor protocol: both apps write `workspace/floor/<app>.json` while their voice speaks, so the voices take turns |
| `duck` | Quietens Spotify and Apple Music while a voice speaks, then restores the volume |
| `voiceclient` | Starts the voice helper through `desktop.childProcess.spawn`, speaks its JSON lines, restarts it with back-off, and turns into no-ops that say why when voice is off (provider `none`, no helper). `createVoiceClient({desktop, voice, app, home, log})` gives `start`, `speak`, `stop`, `clear`, `focus`, `listenStart`, `listenStop`, `status`, `on`, `close`, `state` |
| `dbport` | Moves an app's store from one artifact to another: the export walk, the `agent-kit-export` v1 JSON format, a validator, per-app migration rules, `dbportImportPlan` (skips docs already present, keeps settings unless chosen) and `dbportApply` (assets re-uploaded, ids rewritten, batched writes). Pure: the store, fetch and upload are arguments |
| `sleep` | `sleep(ms)` and the reduced-motion flag |
| `cap` | Waits for the Claude desktop host and returns one of its capabilities |

`core/manifest.json` lists each module's file, exports and what the host app must provide (for example `floor` needs `desktop`, `WS`, `db`, `log`, `FLOOR_ME` and `FLOOR_OTHER`). The modules are plain declarations with no `import` or `export`, so they can be pasted into a classic `<script>`.

`avatars/faces.py` holds the SVG face helpers (`svg`, `uri`, `patch`); each app keeps its own faces in its own `avatars/build.py`.

## How an app embeds it

Apps stay single HTML files. Where a module belongs, the HTML has a marker pair:

```
/*KIT:sessions:BEGIN from agent-kit core/sessions.js; run npm run embed, don't edit here*/
…the module's text…
/*KIT:sessions:END*/
```

`node scripts/embed.js [--app <dir>] [--check]` replaces every such block in the app's `*.html` with the module's current text and writes `kit.lock` (agent-kit version, commit and a hash per block). With `--check` it writes nothing and exits 1 if any block differs from the source or `kit.lock` is out of step; each app runs that in its test run.

agent-kit is found at `<app>/node_modules/agent-kit` if present, else at the sibling folder `<app>/../agent-kit`. Apps list it as an optional dependency, `"agent-kit": "github:Cassius2584/agent-kit#v0.3.0"`: install it with npm once this repo is public, and use the sibling folder until then. Each app's `npm run embed` calls its `scripts/kit.js`, which locates the kit and runs `scripts/embed.js`.

To change shared code: edit `core/<name>.js`, run `npm test` here, tag a version, then run `npm run embed` in each app and commit the result.

## Voice helper

`voice/` is a long-running Python process that gives the apps a voice (Google Chirp 3 HD streaming, speech-to-text, the floor). It is optional; see [voice/README.md](voice/README.md) for setup. Its tests (unittest, all fakes; `live_test.py` talks to Google and is not part of them): `cd voice && .venv/bin/python -m unittest tests.test_engine tests.test_floor tests.test_protocol_config tests.test_stt_auth` after `voice/setup.sh`.

## Tests

`npm test` runs every `core/tests/*.test.js` (Node 18+, no dependencies).

## Licence

MIT.
