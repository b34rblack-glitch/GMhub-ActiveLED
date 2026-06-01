#!/bin/bash
# ── Arcane Conclave — Treasury Ledger : macOS launcher ──
# Double-click in Finder. (First time: right-click > Open to clear Gatekeeper.)
# Keep the Terminal window OPEN while you work; close it to stop.
cd "$(dirname "$0")" || exit 1
echo "Starting Arcane Conclave - Treasury Ledger..."
echo
if command -v python3 >/dev/null 2>&1; then
  python3 server.py
elif command -v python >/dev/null 2>&1; then
  python server.py
else
  echo "Python 3 is required. Install it from https://www.python.org/downloads/ (or 'brew install python3') and re-run."
  read -n 1 -s -r -p "Press any key to close..."
fi
