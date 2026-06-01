#!/bin/bash
# ── Arcane Conclave — Treasury Ledger : Linux launcher ──
# Run:  ./Start-Linux.sh   (or double-click and choose "Run in Terminal")
# Keep the terminal OPEN while you work; close it / Ctrl+C to stop.
cd "$(dirname "$0")" || exit 1
echo "Starting Arcane Conclave - Treasury Ledger..."
echo
if command -v python3 >/dev/null 2>&1; then
  python3 server.py
elif command -v python >/dev/null 2>&1; then
  python server.py
else
  echo "Python 3 is required. Install it with your package manager (e.g. 'sudo apt install python3') and re-run."
  read -n 1 -s -r -p "Press any key to close..."
fi
