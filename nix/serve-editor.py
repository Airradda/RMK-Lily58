import argparse
import os
import shutil
import subprocess
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

parser = argparse.ArgumentParser(prog="lily58-editor")
parser.add_argument("site", help=argparse.SUPPRESS)
parser.add_argument("--open", action="store_true", help="open a dedicated Web Bluetooth window")
parser.add_argument("--port", type=int, help="loopback port (default 8058, automatic with --open)")
args = parser.parse_args()

if args.open:
    browser = shutil.which("helium") or shutil.which("chromium") or shutil.which("google-chrome")
    if not browser:
        parser.error("Install Helium, Chromium or Google Chrome, or run without --open.")

port = args.port if args.port is not None else (0 if args.open else 8058)
handler = partial(SimpleHTTPRequestHandler, directory=args.site)
with ThreadingHTTPServer(("127.0.0.1", port), handler) as server:
    url = f"http://127.0.0.1:{server.server_port}/"
    print(f"Lily58 editor at {url} (Ctrl+C to stop)", flush=True)
    if args.open:
        # A running browser would ignore feature flags passed to a new window.
        data = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
        profile = data / "lily58-editor" / Path(browser).name
        subprocess.Popen([
            browser, f"--user-data-dir={profile}", "--no-first-run",
            "--enable-features=WebBluetooth", f"--app={url}",
        ])
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
