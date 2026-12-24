"""Router supervisor, local static UI server and the optional world feed service."""
import getpass
import json
import logging
import mimetypes
import os
import secrets
import signal
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

from .gate import Gate

log = logging.getLogger("zfleet.station")
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("application/wasm", ".wasm")

ROOT = Path(__file__).resolve().parents[1]  # [cheesecake] the repo, or site-packages when installed
EXE = ".exe" if os.name == "nt" else ""
_job = None


# [cheesecake] Linux: set PR_SET_PDEATHSIG (SIGKILL), then become the child. Not preexec_fn,
# [cheesecake] which deadlocks the forked child when other threads are running.
PDEATHSIG = ("import ctypes, os, sys; ctypes.CDLL(None).prctl(1, 9); "
             "os.getppid() == int(sys.argv[1]) and os.execv(sys.argv[2], sys.argv[2:])")


def _windows_job(process):
    global _job
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.restype = wintypes.HANDLE
    kernel.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    kernel.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    if _job is None:
        class Basic(ctypes.Structure):
            _fields_ = [("process_time", ctypes.c_int64), ("job_time", ctypes.c_int64), ("flags", wintypes.DWORD),
                        ("min_set", ctypes.c_size_t), ("max_set", ctypes.c_size_t), ("processes", wintypes.DWORD),
                        ("affinity", ctypes.c_size_t), ("priority", wintypes.DWORD), ("scheduling", wintypes.DWORD)]

        class Extended(ctypes.Structure):
            _fields_ = [("basic", Basic), ("io", ctypes.c_uint64 * 6), ("memory", ctypes.c_size_t * 4)]

        job = kernel.CreateJobObjectW(None, None)
        limits = Extended()
        limits.basic.flags = 0x2000  # [cheesecake] KILL_ON_JOB_CLOSE: the handle closes when we die
        if not job or not kernel.SetInformationJobObject(job, 9, ctypes.byref(limits), ctypes.sizeof(limits)):
            raise ctypes.WinError(ctypes.get_last_error())
        _job = job
    if not kernel.AssignProcessToJobObject(_job, int(process._handle)):
        raise ctypes.WinError(ctypes.get_last_error())


def spawn(command, cwd, output, env=None):
    """Start a child that dies with us, even on a hard kill (Windows and Linux)."""
    command = [str(c) for c in command]
    if sys.platform.startswith("linux"):
        command = [sys.executable, "-I", "-c", PDEATHSIG, str(os.getpid())] + command
    with open(output, "ab") as sink:
        process = subprocess.Popen(command, cwd=str(cwd), env=env, stdin=subprocess.DEVNULL, stdout=sink,
                                   stderr=sink)
    if os.name == "nt":
        try:
            _windows_job(process)
        except OSError as exc:
            log.warning("child may outlive a hard kill of zfleet: %s", exc)
    return process


def _accepting(port, host="127.0.0.1"):
    # [cheesecake] short: Windows takes seconds to refuse, a local listener answers at once
    try:
        with socket.create_connection((host, port), timeout=0.1):
            return True
    except OSError:
        return False


def router_bin():
    return Path(os.environ.get("ZFLEET_BIN") or Path.home() / ".zfleet" / "bin")


def router_config(tcp_port, websocket, bin_dir=None, listen="0.0.0.0", credentials_file=None):
    search = json.dumps(str(Path(bin_dir or router_bin()).resolve()))
    auth = ("\n  transport: { auth: { usrpwd: { dictionary_file: %s } } }," % json.dumps(str(credentials_file))
            if credentials_file else "")
    return """{
  mode: "router",
  listen: { endpoints: ["tcp/%s:%d"] },
  scouting: { multicast: { enabled: false } },%s
  plugins_loading: { enabled: true, search_dirs: [%s] },
  plugins: { remote_api: { websocket_port: "%s:%d" } }
}""" % (listen, int(tcp_port), auth, search, websocket[0], int(websocket[1]))


def _private_address():
    """Where the unguarded websocket goes: a random loopback address and port, so a web page cannot find
    it by scanning. macOS has only 127.0.0.1, so there just the port is random."""
    host = "127.0.0.1" if sys.platform == "darwin" else "127.%d.%d.%d" % (
        1 + secrets.randbelow(254), secrets.randbelow(256), 1 + secrets.randbelow(254))
    with socket.socket() as probe:
        probe.bind((host, 0))
        return host, probe.getsockname()[1]


def _owner_only(path):
    if os.name != "nt":
        os.chmod(str(path), 0o600)
        return
    user = "%s\\%s" % (os.environ.get("USERDOMAIN", "."), getpass.getuser())
    icacls = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "icacls.exe"
    # [cheesecake] drop inherited entries, then any explicit SYSTEM, Administrators, owner, Everyone or Users one
    others = ["*S-1-5-18", "*S-1-5-32-544", "*S-1-3-4", "*S-1-1-0", "*S-1-5-11", "*S-1-5-32-545"]
    done = subprocess.run([str(icacls), str(path), "/inheritance:r", "/grant:r", user + ":F", "/remove:g"] + others,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if done.returncode:
        raise RuntimeError("cannot make %s readable by this user only" % path)


def load_credentials(path):
    """(user, password) from the router's dictionary file; created once, readable by this user only."""
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        os.close(os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
        try:
            _owner_only(path)  # [cheesecake] before the secret is in it
            path.write_bytes(b"zfleet:%s\n" % secrets.token_urlsafe(24).encode("ascii"))
        except BaseException:
            path.unlink()
            raise
    user, _, password = path.read_text(encoding="ascii").strip().partition(":")
    if not (user and password):
        raise RuntimeError("bad credentials file %s; delete it to create a new password" % path)
    _owner_only(path)
    return user, password


def _first(candidates, inside=""):
    """First candidate folder that has `inside`, else the first candidate."""
    paths = [Path(c).resolve() for c in candidates if c]
    return next((p for p in paths if (p / inside).exists()), paths[0])


class Station:
    def __init__(self, tcp_port=7447, http_port=8080, ws_port=10000, no_open=False, ui_dir=None, plugin_dir=None,
                 bin_dir=None, config_path=None, world=None, settings_path=None, secure=None, listen="0.0.0.0",
                 dev_origins=()):
        self.tcp_port, self.http_port, self.ws_port, self.no_open = int(tcp_port), int(http_port), int(ws_port), no_open
        wanted = ui_dir or os.environ.get("ZFLEET_UI")
        self.ui_dir = _first([wanted] if wanted else [ROOT / "ui" / "dist", Path.cwd() / "ui" / "dist"], "index.html")
        self.plugin_dir = _first([plugin_dir] if plugin_dir else
                                 [ROOT / "plugins" / "ui", Path.cwd() / "plugins" / "ui"])
        self.bin_dir = Path(bin_dir or router_bin()).resolve()
        self.config_path = Path(config_path or Path.home() / ".zfleet" / "station.json5")
        self.settings_path = Path(settings_path or self.config_path.parent / "station-settings.json")
        self.world = world  # [cheesecake] --world / --no-world, or None = as remembered
        self.secure, self.listen, self.dev_origins = secure, listen, tuple(dev_origins)
        self.credentials = self.gate = self.websocket = None
        self.credentials_path = self.settings_path.parent / "credentials"
        self.process = self.world_process = self.server = None
        self._world_path = None
        self._world_disabled, self._world_on, self._world_due, self._world_delay = world is False, False, 0.0, 0.5
        self._threads = []
        self._stop, self._wake = threading.Event(), threading.Event()
        self._lock = threading.RLock()  # [cheesecake] no child is started once stop() began

    def _router_path(self):
        return self.bin_dir / ("zenohd" + EXE)

    def world_binary(self):
        """Beside the router binaries, then the source build; absent in a core-only install."""
        name = "zfleet-world" + EXE
        found = (self.bin_dir / name, ROOT / "world" / "target" / "release" / name)
        return next((p for p in found if p.is_file()), None)

    def _settings(self):
        try:
            stored = json.loads(self.settings_path.read_text(encoding="utf-8"))
            return stored if isinstance(stored, dict) else {}
        except (OSError, ValueError):
            return {}

    def _remember(self, **values):
        stored = dict(self._settings(), **values)
        if stored != self._settings():
            self.settings_path.parent.mkdir(parents=True, exist_ok=True)
            self.settings_path.write_text(json.dumps(stored), encoding="utf-8")

    def _load_world(self):
        """Settings: "world": false = disabled; "world_on" = the last switch position. Off by default."""
        self._world_path = self.world_binary()
        if self._world_path is not None and self.world is not None:  # [cheesecake] no binary, no trace
            self._remember(world=True, world_on=True) if self.world else self._remember(world=False)
        stored = self._settings()
        self._world_disabled = self.world is False or (self.world is None and stored.get("world") is False)
        self._world_on = (self._world_path is not None and not self._world_disabled
                          and stored.get("world_on") is True)
        if self.world and self._world_path is None:
            log.warning("zfleet-world is not installed")

    def world_state(self):
        if self._world_disabled:
            return "disabled"
        if self._world_path is None:
            return "missing"
        return "on" if self._world_on else "off"

    def _world_running(self):
        return self.world_process is not None and self.world_process.poll() is None

    def _wait_world(self, timeout=5.0):
        deadline = time.monotonic() + timeout
        while self._world_running() != self._world_on and time.monotonic() < deadline and not self._stop.is_set():
            time.sleep(0.02)

    def set_world(self, on):
        """Start or stop the feed service and remember the choice."""
        if self._world_disabled or self._world_path is None:
            return
        with self._lock:
            self._world_on, self._world_due, self._world_delay = bool(on), 0.0, 0.5
            self._remember(world_on=bool(on))
        self._wake.set()  # [cheesecake] the supervisor spawns: on Linux a child dies with its spawning thread
        self._wait_world()

    def _load_secure(self):
        """--secure is remembered like the World switch. A loopback-only router (the demo) needs none."""
        self.credentials = None
        if self.listen.startswith("127."):
            return
        if self.secure is not None:
            self._remember(secure=self.secure)
        if self.secure or (self.secure is None and self._settings().get("secure") is True):
            self.credentials = load_credentials(self.credentials_path)
        else:
            log.warning("any device on the network can drive the robots; use: zfleet station --secure")

    def robot_setup(self):
        return ("Secure mode. On each robot, set ZFLEET_PASSWORD to the password in %s and add to its config:\n"
                "zenoh:\n  transport/auth/usrpwd: {user: %s, password: \"${ZFLEET_PASSWORD}\"}"
                % (self.credentials_path, self.credentials[0]))

    def _start_router(self):
        self.process = spawn([self._router_path(), "-c", self.config_path], self.bin_dir,
                             self.config_path.with_name("router.log"))

    def _start_world(self):
        env = None
        if self.credentials:  # [cheesecake] environment, not arguments: other users can read a command line
            env = dict(os.environ, ZFLEET_USER=self.credentials[0], ZFLEET_PASSWORD=self.credentials[1])
        self.world_process = spawn([self._world_path, "--connect", "tcp/127.0.0.1:%d" % self.tcp_port,
                                    "--cache-dir", self.config_path.parent / "world-cache"],
                                   self.config_path.parent, self.config_path.with_name("world.log"), env)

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
                raw = unquote(path.split("?", 1)[0].split("#", 1)[0])
                base, suffix = station.ui_dir, raw[1:]
                if raw.startswith("/plugins/"):
                    base, suffix = station.plugin_dir, raw[len("/plugins/"):]
                parts = suffix.split("/")
                # [cheesecake] rejected before resolve(): a UNC path there would already contact a server
                if "\\" in suffix or ":" in suffix or "\0" in suffix or ".." in parts or suffix.startswith("/"):
                    return str(base / "__not_found__")
                candidate = (base / suffix).resolve()
                if candidate != base and base not in candidate.parents:
                    return str(base / "__not_found__")
                if candidate.is_dir():
                    candidate = candidate / "index.html"
                return str(candidate)

            def _send(self, body, content_type):
                self.send_response(200)
                self.send_header("Content-Type", content_type + "; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                path = self.path.split("?", 1)[0]
                if path == "/station.json":
                    self._world()
                elif path == "/plugins.json":
                    self._send(station._plugins_json(), "application/json")
                elif path == "/" and not (station.ui_dir / "index.html").is_file():
                    self._send(("<!doctype html><html><body><pre>%s</pre></body></html>" % station.missing_ui()
                                .replace("&", "&amp;").replace("<", "&lt;")).encode("utf-8"), "text/html")
                else:
                    super().do_GET()

            def _world(self):
                self._send(json.dumps({"world": station.world_state()}).encode("utf-8"), "application/json")

            def do_POST(self):
                try:
                    length = int(self.headers.get("Content-Length") or 0)
                except ValueError:
                    length = -1
                if not 0 <= length <= 1024:
                    return self.send_error(413)
                body = self.rfile.read(length)  # [cheesecake] read first, or a refusal resets the connection
                if self.path.split("?", 1)[0] != "/world":
                    return self.send_error(404)
                # [cheesecake] only our own page: another website (or a rebound DNS name) cannot switch it
                host, port = self.headers.get("Host", ""), self.server.server_address[1]
                if host not in ("127.0.0.1:%d" % port, "localhost:%d" % port) \
                        or self.headers.get("Origin") != "http://" + host:
                    return self.send_error(403)
                if (self.headers.get("Content-Type") or "").split(";")[0].strip().lower() != "application/json":
                    return self.send_error(415)
                if station.world_state() == "disabled":
                    return self.send_error(403, "world layers are disabled")
                try:
                    on = json.loads(body.decode("utf-8"))["on"]
                except (ValueError, KeyError, TypeError):
                    on = None
                if not isinstance(on, bool):
                    return self.send_error(400, 'expected {"on": true or false}')
                station.set_world(on)
                self._world()

            def list_directory(self, path):
                self.send_error(404)

            def log_message(self, fmt, *args):
                log.debug("http " + fmt, *args)

        return ThreadingHTTPServer(("127.0.0.1", self.http_port), Handler)

    def missing_ui(self):
        return ("UI files not found in %s. In a source checkout run: npm --prefix ui ci && npm --prefix ui run build. "
                "Otherwise pass --ui-dir or set ZFLEET_UI to a built ui/dist folder." % self.ui_dir)

    def _wait_ready(self, timeout=10.0):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if self.process.poll() is not None:
                raise RuntimeError("router exited at start; see %s" % self.config_path.with_name("router.log"))
            if _accepting(self.tcp_port) and _accepting(self.websocket[1], self.websocket[0]):
                return
            time.sleep(0.05)
        raise RuntimeError("router did not open ports %d and %d; run zfleet setup, or see %s"
                           % (self.tcp_port, self.ws_port, self.config_path.with_name("router.log")))

    def start(self):
        self._stop.clear()
        if not self._router_path().exists():
            raise FileNotFoundError("router not installed; run zfleet setup")
        for port in (self.tcp_port, self.ws_port, self.http_port):
            if _accepting(port):  # [cheesecake] else we would talk to somebody else's router
                raise RuntimeError("port %d is already in use; is another station running?" % port)
        self.config_path.parent.mkdir(parents=True, exist_ok=True)
        self._load_secure()
        self.websocket = _private_address()
        self.config_path.write_text(
            router_config(self.tcp_port, self.websocket, self.bin_dir, self.listen,
                          self.credentials_path if self.credentials else None), encoding="utf-8")
        try:
            self.server = self._make_server()
            self._threads = [threading.Thread(target=self.server.serve_forever, args=(0.1,), name="zfleet-http",
                                              daemon=True)]
            self._threads[0].start()
            if not (self.ui_dir / "index.html").is_file():
                log.warning(self.missing_ui())
            self._start_router()
            self._wait_ready()
            web = self.server.server_address[1]
            origins = ("http://127.0.0.1:%d" % web, "http://localhost:%d" % web) + self.dev_origins
            self.gate = Gate(self.ws_port, self.websocket, origins)
            self._load_world()
            self._threads.append(threading.Thread(target=self._supervise, name="zfleet-supervisor", daemon=True))
            self._threads[-1].start()
            self._wait_world()
        except BaseException:
            self.stop()
            raise
        url = "http://127.0.0.1:%d/?router=ws/127.0.0.1:%d" % (self.http_port, self.ws_port)
        log.info("station ready: %s", url)
        if self.credentials:
            print(self.robot_setup(), flush=True)
        if not self.no_open:
            webbrowser.open(url)

    @staticmethod
    def _end(child):
        if child and child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=3)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait(timeout=3)

    def _supervise(self):
        """Restarts the router, and keeps the world service matching its switch."""
        router_due, router_delay = 0.0, 0.5
        while True:
            self._wake.wait(0.25)
            self._wake.clear()
            with self._lock:
                if self._stop.is_set():
                    return
                now = time.monotonic()
                if self.process.poll() is not None and now >= router_due:
                    log.warning("zenohd exited; restarting")
                    router_due, router_delay = now + router_delay, min(router_delay * 2, 10.0)
                    try:
                        self._start_router()
                    except OSError:
                        log.exception("router restart failed")
                if not self._world_on:
                    self._end(self.world_process)
                elif not self._world_running() and now >= self._world_due:
                    self._world_due, self._world_delay = now + self._world_delay, min(self._world_delay * 2, 10.0)
                    try:
                        self._start_world()
                    except OSError as exc:
                        log.warning("world layers unavailable: %s", exc)  # [cheesecake] robots come first
                        self._world_on = False

    def run(self):
        old = {}
        for name in ("SIGTERM", "SIGBREAK", "SIGHUP"):
            if hasattr(signal, name) and threading.current_thread() is threading.main_thread():
                old[getattr(signal, name)] = signal.signal(getattr(signal, name), lambda *_: self._stop.set())
        try:
            self.start()
            while not self._stop.wait(0.25):
                pass
        except KeyboardInterrupt:
            pass
        finally:
            self.stop()
            for number, handler in old.items():
                signal.signal(number, handler)
        return 0

    def stop(self):
        if self.gate:
            self.gate.close()
            self.gate = None
        with self._lock:
            self._stop.set()
            self._wake.set()
            self._end(self.world_process)
            self._end(self.process)
        if self.server:
            if self._threads and self._threads[0].is_alive():
                self.server.shutdown()
            self.server.server_close()
            self.server = None
        for thread in self._threads:
            if thread is not threading.current_thread() and thread.ident:
                thread.join(timeout=2)


def run(**kwargs):
    return Station(**kwargs).run()
