#!/usr/bin/env python3
# ─────────────────────────────────────────────────────────────────────────
#  Arcane Conclave — Treasury Ledger : offline local server
#  Serves this folder on http://127.0.0.1 (loopback only — no internet) and
#  reads/writes ledger-data.json in this same folder. That file is the single
#  source of truth; put the folder in OneDrive/Drive and it follows you.
#
#  Run:  python3 server.py     (or just double-click a Start-* launcher)
#  Stop: close this window / Ctrl+C
# ─────────────────────────────────────────────────────────────────────────
import http.server
import socketserver
import json
import os
import sys
import shutil
import tempfile
import datetime
import threading
import webbrowser
import mimetypes
import urllib.parse

BASE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(BASE, "ledger-data.json")
BACKUP_DIR = os.path.join(BASE, "backups")
KEEP_BACKUPS = 15
PORTS = range(7878, 7898)

mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/json", ".json")
mimetypes.add_type("font/woff2", ".woff2")


def resolve_static(url_path):
    """Map a URL path to a real file inside BASE, blocking traversal."""
    path = urllib.parse.urlparse(url_path).path
    if path in ("", "/"):
        path = "/index.html"
    rel = os.path.normpath(path.lstrip("/"))
    if rel.startswith("..") or os.path.isabs(rel):
        return None
    full = os.path.abspath(os.path.join(BASE, rel))
    if full != BASE and not full.startswith(BASE + os.sep):
        return None
    return full


class Handler(http.server.BaseHTTPRequestHandler):
    def _send(self, code, body=b"", ctype="application/octet-stream"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if body:
            self.wfile.write(body)

    def do_GET(self):
        if self.path.split("?")[0] == "/api/data":
            return self._get_data()
        full = resolve_static(self.path)
        if not full or not os.path.isfile(full):
            return self._send(404, b"Not found", "text/plain; charset=utf-8")
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype += "; charset=utf-8"
        with open(full, "rb") as f:
            self._send(200, f.read(), ctype)

    def _get_data(self):
        # The "pull": hand back the folder's current data file (or null on first run).
        if os.path.isfile(DATA):
            try:
                with open(DATA, "rb") as f:
                    raw = f.read()
                json.loads(raw.decode("utf-8"))  # validate it's real JSON
                return self._send(200, raw, "application/json; charset=utf-8")
            except Exception:
                pass
        return self._send(200, b"null", "application/json; charset=utf-8")

    def do_POST(self):
        if self.path.split("?")[0] != "/api/data":
            return self._send(404, b"Not found", "text/plain; charset=utf-8")
        try:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            obj = json.loads(raw.decode("utf-8"))  # validate before touching disk
            pretty = json.dumps(obj, indent=2, ensure_ascii=False).encode("utf-8")

            # atomic write: temp file in the same folder, then replace
            fd, tmp = tempfile.mkstemp(dir=BASE, prefix=".ledger-", suffix=".tmp")
            with os.fdopen(fd, "wb") as f:
                f.write(pretty)
            os.replace(tmp, DATA)

            # timestamped backup, pruned to the last KEEP_BACKUPS
            os.makedirs(BACKUP_DIR, exist_ok=True)
            stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
            shutil.copy2(DATA, os.path.join(BACKUP_DIR, "ledger-data-%s.json" % stamp))
            backups = sorted(b for b in os.listdir(BACKUP_DIR)
                             if b.startswith("ledger-data-") and b.endswith(".json"))
            for old in backups[:-KEEP_BACKUPS]:
                try:
                    os.remove(os.path.join(BACKUP_DIR, old))
                except OSError:
                    pass

            payload = json.dumps({"ok": True, "savedAt": datetime.datetime.now().isoformat()})
            self._send(200, payload.encode("utf-8"), "application/json; charset=utf-8")
        except Exception as exc:
            payload = json.dumps({"ok": False, "error": str(exc)})
            self._send(400, payload.encode("utf-8"), "application/json; charset=utf-8")

    def log_message(self, *args):
        pass  # keep the console quiet


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def main():
    httpd = None
    port = None
    for p in PORTS:
        try:
            httpd = Server(("127.0.0.1", p), Handler)
            port = p
            break
        except OSError:
            continue
    if httpd is None:
        print("Could not open a local port in 7878-7897. Is the ledger already running?")
        input("Press Enter to close...")
        sys.exit(1)

    url = "http://127.0.0.1:%d/" % port
    bar = "=" * 60
    print(bar)
    print("  ARCANE CONCLAVE - TREASURY LEDGER   (offline / local only)")
    print(bar)
    print("  Open in browser : %s" % url)
    print("  Data file       : %s" % DATA)
    print("  Backups         : %s (last %d saves)" % (BACKUP_DIR, KEEP_BACKUPS))
    print()
    print("  Keep this window OPEN while you work.")
    print("  Close it (or press Ctrl+C) to stop the ledger.")
    print(bar)
    threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nLedger stopped. Your data is saved in the folder.")


if __name__ == "__main__":
    main()
