"""Router supervisor and local static UI server."""
import json
import logging
import mimetypes
import os
import subprocess
import sys
import threading
import time
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

log = logging.getLogger("zfleet.station")
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/javascript", ".mjs")


def router_config(tcp_port=7447, ws_port=10000, bin_dir=None):
    search = json.dumps(str(Path(bin_dir or Path.home() / ".zfleet" / "bin").resolve()))
    return """{
  mode: "router",
  listen: { endpoints: ["tcp/0.0.0.0:%d"] },
  scouting: { multicast: { enabled: false } },
  plugins_loading: { enabled: true, search_dirs: [%s] },
  plugins: { remote_api: { websocket_port: "127.0.0.1:%d" } }
}""" % (int(tcp_port), search, int(ws_port))


class Station:
    def __init__(self, tcp_port=7447, http_port=8080, ws_port=10000, no_open=False, ui_dir=None, plugin_dir=None, bin_dir=None, config_path=None):
        self.tcp_port, self.http_port, self.ws_port, self.no_open = int(tcp_port), int(http_port), int(ws_port), no_open
        root = Path(__file__).resolve().parents[1]
        self.ui_dir = Path(ui_dir or root / "ui" / "dist").resolve()
        self.plugin_dir = Path(plugin_dir or root / "plugins" / "ui").resolve()
        self.bin_dir = Path(bin_dir or Path.home() / ".zfleet" / "bin").resolve()
        self.config_path = Path(config_path or Path.home() / ".zfleet" / "station.json5")
        self.process = None
        self.server = None
        self._thread = None
        self._stop = threading.Event()

    def _router_path(self):
        name = "zenohd.exe" if os.name == "nt" else "zenohd"
        return self.bin_dir / name

    def _start_router(self):
        router = self._router_path()
        if not router.exists():
            raise FileNotFoundError("router not installed; run zfleet setup")
        self.config_path.parent.mkdir(parents=True, exist_ok=True)
        self.config_path.write_text(router_config(self.tcp_port, self.ws_port, self.bin_dir), encoding="utf-8")
        self.process = subprocess.Popen([str(router), "-c", str(self.config_path)], cwd=str(self.bin_dir),
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def _plugins_json(self):
        result = []
        if self.plugin_dir.exists():
            for path in sorted(self.plugin_dir.iterdir()):
                if path.is_file() and path.suffix.lower() in (".js", ".mjs"):
                    result.append("/plugins/" + path.name)
        return json.dumps(result).encode("utf-8")

    def _make_server(self):
        station = self
        class Handler(SimpleHTTPRequestHandler):
            def translate_path(self, path):
                raw = path.split("?", 1)[0].split("#", 1)[0]
                if raw == "/plugins.json":
                    return str(station.ui_dir / "__plugins_json__")
                if raw.startswith("/plugins/"):
                    base, suffix = station.plugin_dir, raw[len("/plugins/"):]
                else:
                    base, suffix = station.ui_dir, raw.lstrip("/")
                candidate = (base / suffix).resolve()
                try:
                    candidate.relative_to(base)
                except ValueError:
                    return str(base / "__not_found__")
                if raw == "/" or candidate.is_dir():
                    candidate = candidate / "index.html"
                return str(candidate)

            def do_GET(self):
                if self.path.split("?", 1)[0] == "/plugins.json":
                    body = station._plugins_json()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                super().do_GET()

            def log_message(self, fmt, *args):
                log.info("http " + fmt, *args)
        return ThreadingHTTPServer(("127.0.0.1", self.http_port), Handler)

    def start(self):
        self._stop.clear()
        self._start_router()
        self.server = self._make_server()
        self._thread = threading.Thread(target=self.server.serve_forever, name="zfleet-http", daemon=True)
        self._thread.start()
        self._supervisor = threading.Thread(target=self._supervise, name="zfleet-router", daemon=True)
        self._supervisor.start()
        if not self.no_open:
            webbrowser.open("http://127.0.0.1:%d/?router=ws/127.0.0.1:%d" % (self.http_port, self.ws_port))

    def _supervise(self):
        while not self._stop.wait(0.5):
            if self.process and self.process.poll() is not None:
                log.warning("zenohd exited; restarting")
                try:
                    self._start_router()
                except Exception:
                    log.exception("router restart failed")

    def run(self):
        self.start()
        try:
            while not self._stop.wait(0.25):
                pass
        except KeyboardInterrupt:
            pass
        finally:
            self.stop()
        return 0

    def stop(self):
        self._stop.set()
        if self.server:
            self.server.shutdown()
            self.server.server_close()
        if self.process and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self.process.kill()
        for thread_name in ("_thread", "_supervisor"):
            thread = getattr(self, thread_name, None)
            if thread and thread is not threading.current_thread():
                thread.join(timeout=2)


def run(**kwargs):
    return Station(**kwargs).run()
