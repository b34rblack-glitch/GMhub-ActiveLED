# Arcane Conclave — Treasury Ledger (portable build)

An offline, folder-synced port of the "Arcane Conclave" pricing/expense
tracker artifact. The app is a React single-page app; persistence is a tiny
local server that reads/writes `ledger-data.json` in its own folder (the
single source of truth). Drop the `dist/` folder in OneDrive/Drive and it
syncs across desktops.

**End users:** see [`dist/README.txt`](dist/README.txt) and run a `Start-*` launcher.

## Layout
```
src/            React source (App.jsx is the ported artifact)
dist/           the shippable, self-contained app folder
  index.html        app shell
  app.js            bundled React + app (built artifact, committed)
  ledger-data.json  data / single source of truth
  server.py         local server (Python; verified)
  server.ps1        local server (PowerShell; Windows no-Python fallback)
  Start-*           launchers (Windows / Mac / Linux)
  README.txt        end-user instructions
test/           jsdom render check
```

## How persistence works
- App load → `GET /api/data` (pull from `ledger-data.json`).
- "Save to folder" → `POST /api/data` (atomic write + timestamped backup in `backups/`, last 15).
- Opened as a bare `file://` with no server → falls back to `localStorage` + JSON download/upload, and shows a banner. (The File System Access API can't write from a `file://` origin, which is why a localhost server is used.)

## Develop
```bash
npm install
npm run build              # bundle src -> dist/app.js (esbuild)
node test/render-check.mjs # mount the bundle in jsdom, assert it renders
```
The only runtime change from the original artifact is the storage layer:
`window.storage.get/set` (Claude-artifact-only API) → the folder-backed
`GET/POST /api/data` with a `localStorage` fallback.
