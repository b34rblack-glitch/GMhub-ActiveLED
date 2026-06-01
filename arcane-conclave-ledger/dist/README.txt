╔══════════════════════════════════════════════════════════════════════╗
║   ARCANE CONCLAVE — TREASURY LEDGER                                    ║
║   Offline, portable, folder-synced expense / pricing tracker          ║
╚══════════════════════════════════════════════════════════════════════╝

WHAT THIS IS
────────────
A self-contained copy of your "Arcane Conclave" pricing & cost model.
It runs entirely on your own computer (no internet, no accounts), and it
saves your data into ONE file right here in this folder:

      ledger-data.json   ← the single source of truth

Put this whole folder in OneDrive / Google Drive / Dropbox and it follows
you to every computer those services sync to.


HOW TO RUN IT
─────────────
  • Windows : double-click   Start-Windows.cmd
  • macOS   : double-click   Start-Mac.command   (first time: right-click → Open)
  • Linux   : run            ./Start-Linux.sh

A small black window opens (that's the local ledger running) and your web
browser pops up with the app. KEEP THAT WINDOW OPEN while you work.
Close it when you're done to stop the ledger.

If the browser doesn't open on its own, look at the window — it prints a
line like "Open in browser: http://127.0.0.1:7878/" — open that yourself.


HOW SAVING & SYNC WORK
──────────────────────
  • On launch the app PULLS the latest ledger-data.json from this folder.
  • Edit anything, then click  "💾 Save to folder"  to write it back.
  • The cloud (OneDrive/Drive) syncs that file to your other devices.
  • "↻ Reload" re-pulls the file (handy if another device just saved).
  • Every save also drops a timestamped copy in the  backups/  folder
    (last 15 kept), so you can recover an earlier version if needed.

GOLDEN RULE for multiple devices:
  Click SAVE before you leave one device, and give the cloud a few seconds
  to sync before you open it on another. Don't edit on two devices at the
  same time, or the cloud will create a "conflicted copy".


GOOD TO KNOW
────────────
  • Phones/tablets can't run the local server, so true folder-sync is
    desktop-only (Windows / Mac / Linux). You can still read/print from a
    phone by opening ledger-data.json, but editing is desktop-only.

  • "⬇ CSV"  exports a spreadsheet snapshot.
    "⬇ JSON" downloads a backup copy of your data.
    "⬆ Import" loads a ledger-data.json you pick (e.g. a backup).

  • If you ever double-click  index.html  directly (instead of a Start-*
    launcher), the app still opens but shows a "Folder sync is off" banner —
    browsers don't allow a bare file to write to disk. Use a launcher to
    save into the folder.

  • Windows: Python isn't required — the launcher falls back to a built-in
    PowerShell server. But if anything feels sluggish, installing Python
    (free, Microsoft Store) gives the smoothest experience.

  • First launch may show a Windows SmartScreen / Defender prompt or a Mac
    Gatekeeper prompt because the launcher isn't code-signed. Choose
    "More info → Run anyway" (Windows) or right-click → Open (Mac). It only
    talks to 127.0.0.1 (your own machine) — nothing leaves your computer.


WHAT'S IN THIS FOLDER
─────────────────────
  index.html .......... the app shell
  app.js .............. the whole ledger (React, bundled for offline use)
  ledger-data.json .... YOUR DATA (the single source of truth)
  backups/ ............ automatic timestamped save history
  server.py ........... local server (Python · Win/Mac/Linux)
  server.ps1 .......... local server (PowerShell · Windows fallback)
  Start-Windows.cmd / Start-Mac.command / Start-Linux.sh  ... launchers
  README.txt .......... this file
