import http.client
import json
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from conftest import agent_config, free_port, needs_router, wait_for
from zfleet import station as station_module
from zfleet.agent import Agent
from zfleet.station import Station, _accepting

ROOT = Path(__file__).resolve().parents[1]
pytestmark = pytest.mark.slow


def get(port, path):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
    try:
        conn.request("GET", path)
        response = conn.getresponse()
        return response.status, response.read()
    finally:
        conn.close()


@pytest.fixture
def web(tmp_path):
    ui, plugins = tmp_path / "ui", tmp_path / "plugins"
    ui.mkdir()
    plugins.mkdir()
    (ui / "index.html").write_text("<html>app</html>", encoding="utf-8")
    (ui / "a b.js").write_text("spaced", encoding="utf-8")
    (ui / "assets").mkdir()
    (plugins / "speed.js").write_text("export default 1", encoding="utf-8")
    (tmp_path / "secret.txt").write_text("SECRET", encoding="utf-8")
    station = Station(http_port=0, ui_dir=ui, plugin_dir=plugins)
    server = station._make_server()
    threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
    yield station, server
    server.shutdown()
    server.server_close()


def test_static_server_serves_on_localhost_only(web):
    station, server = web
    port = server.server_address[1]
    assert server.server_address[0] == "127.0.0.1"
    assert get(port, "/?router=ws/127.0.0.1:1") == (200, b"<html>app</html>")
    assert get(port, "/a%20b.js") == (200, b"spaced")
    assert get(port, "/plugins/speed.js")[1] == b"export default 1"
    assert json.loads(get(port, "/plugins.json")[1]) == ["/plugins/speed.js"]
    assert get(port, "/assets/")[0] == 404


@pytest.mark.parametrize("path", [
    "/../secret.txt", "/%2e%2e/secret.txt", "/..%2fsecret.txt", "/..%5csecret.txt", "/assets/../../secret.txt",
    "/plugins/../secret.txt", "/plugins/%2e%2e/%2e%2e/secret.txt", "/plugins/..%5c..%5csecret.txt",
    "//127.0.0.1/share/x", "/%5c%5c127.0.0.1%5cshare%5cx", "/C:/Windows/win.ini", "/%2fetc/passwd", "/a%00b",
])
def test_static_server_refuses_traversal(web, path, monkeypatch):
    station, server = web
    resolved = []
    real = Path.resolve
    monkeypatch.setattr(Path, "resolve", lambda self, *a: (resolved.append(str(self)), real(self, *a))[1])
    status, body = get(server.server_address[1], path)
    assert status == 404 and b"SECRET" not in body
    assert not [p for p in resolved if p.startswith(("\\\\", "//"))], "a UNC path was resolved"


def test_missing_ui_is_explained(tmp_path):
    station = Station(http_port=0, ui_dir=tmp_path / "nothing")
    server = station._make_server()
    threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
    try:
        status, body = get(server.server_address[1], "/")
        assert status == 200 and b"npm --prefix ui run build" in body and b"--ui-dir" in body
    finally:
        server.shutdown()
        server.server_close()


def make_station(tmp_path, **kwargs):
    tcp, ws, web_port = free_port(), free_port(), free_port()
    kwargs.setdefault("config_path", tmp_path / "station.json5")
    return Station(tcp, web_port, ws, True, **kwargs)


@needs_router
def test_station_serves_a_real_zenoh_ts_session(tmp_path):
    node = shutil.which("node")
    if not node:
        pytest.skip("Node.js is not installed")
    if not (ROOT / "ui" / "node_modules" / "@eclipse-zenoh" / "zenoh-ts").is_dir():
        pytest.skip("@eclipse-zenoh/zenoh-ts is not installed; run npm --prefix ui ci")
    (tmp_path / "index.html").write_text("<html></html>", encoding="utf-8")
    station = make_station(tmp_path, ui_dir=tmp_path, secure=True)
    station.start()
    user, password = station.credentials
    agent = Agent(agent_config("wsbot", connect=["tcp/127.0.0.1:%d" % station.tcp_port],
                               zenoh={"transport/auth/usrpwd": {"user": user, "password": password}}))
    thread = threading.Thread(target=agent.start, daemon=True)
    try:
        thread.start()
        assert b"<html" in get(station.http_port, "/")[1]
        script = (ROOT / "tests" / "ws_client.mjs").read_text(encoding="utf-8")
        arguments = ["ws/127.0.0.1:%d" % station.ws_port, "http://127.0.0.1:%d" % station.http_port]

        def ui_session():
            done = subprocess.run([node, "--input-type=module", "-e", script] + arguments,
                                  cwd=str(ROOT / "ui"), capture_output=True, text=True, timeout=20)
            assert done.returncode == 0, done.stderr
            result = json.loads(done.stdout.strip().splitlines()[-1])
            assert result["alive"] == "zf/wsbot/alive" and result["answer"]["ok"]
        ui_session()
        old = station.process
        old.kill()
        assert wait_for(lambda: station.process is not old and _accepting(station.tcp_port), 8)
        ui_session()  # [cheesecake] through the same gate, to the restarted router
    finally:
        agent.stop()
        process = station.process
        station.stop()
    assert process.poll() is not None


@needs_router
def test_busy_port_and_failed_router_leave_nothing_behind(tmp_path):
    first = make_station(tmp_path, config_path=tmp_path / "a" / "station.json5")
    first.start()
    try:
        second = make_station(tmp_path, config_path=tmp_path / "b" / "station.json5")
        second.tcp_port = first.tcp_port
        with pytest.raises(RuntimeError, match="already in use"):
            second.start()
        assert second.process is None
    finally:
        first.stop()
    broken = make_station(tmp_path)
    broken._wait_ready = lambda: (_ for _ in ()).throw(RuntimeError("no"))
    with pytest.raises(RuntimeError):
        broken.start()
    assert broken.process.poll() is not None and not _accepting(broken.http_port)


@needs_router
def test_dead_router_is_restarted(tmp_path):
    station = make_station(tmp_path)
    station.start()
    try:
        old = station.process
        old.kill()
        assert wait_for(lambda: station.process is not old and _accepting(station.tcp_port), 5)
    finally:
        station.stop()
    assert station.process.poll() is not None


@pytest.fixture
def fake_world(monkeypatch):
    """A stand-in zfleet-world: records its command line and sleeps. Set binary[0] to "install" it."""
    commands, binary, environments = [], [None], []
    real = station_module.spawn

    def spawn(command, cwd, output, env=None):
        if "zfleet-world" in str(command[0]):
            commands.append([str(c) for c in command])
            environments.append(env)
            command = [sys.executable, "-c", "import time; time.sleep(60)"]
        return real(command, cwd, output, env)
    monkeypatch.setattr(station_module, "spawn", spawn)
    monkeypatch.setattr(Station, "world_binary", lambda self: binary[0])
    spawn.environments = environments
    return commands, binary


@needs_router
def test_world_is_off_by_default_remembered_and_leaves_no_trace_when_absent(tmp_path, fake_world, caplog):
    commands, binary = fake_world

    def cycle(world=None):
        station = make_station(tmp_path, world=world)
        station.start()
        process, state = station.world_process, station.world_state()
        station.stop()
        assert process is None or process.poll() is not None, "world service left running"
        assert (process is not None) == (state == "on")
        return state

    assert cycle() == "missing"
    assert "world" not in caplog.text and not (tmp_path / "station-settings.json").exists()
    assert not commands and not (tmp_path / "world.log").exists()
    binary[0] = tmp_path / "zfleet-world"
    assert cycle() == "off"  # [cheesecake] present but never enabled
    assert cycle(world=True) == "on" and cycle() == "on"
    assert commands[0][1] == "--connect" and commands[0][2].startswith("tcp/127.0.0.1:")
    assert cycle(world=False) == "disabled" and cycle() == "disabled"
    assert len(commands) == 2
    (tmp_path / "station-settings.json").write_text('{"world": false, "world_on": true}', encoding="utf-8")
    assert cycle() == "disabled"
    assert cycle(world=True) == "on"  # [cheesecake] --world enables it again


def post(station, body=b'{"on": true}', host=None, origin=None, content_type="application/json", path="/world"):
    host = host or "127.0.0.1:%d" % station.http_port
    headers = {"Host": host, "Origin": "http://" + host if origin is None else origin, "Content-Type": content_type}
    conn = http.client.HTTPConnection("127.0.0.1", station.http_port, timeout=10)
    try:
        conn.request("POST", path, body, {k: v for k, v in headers.items() if v})
        response = conn.getresponse()
        return response.status, response.read()
    finally:
        conn.close()


@needs_router
def test_world_button_switches_the_service_and_is_remembered(tmp_path, fake_world):
    commands, binary = fake_world
    binary[0] = tmp_path / "zfleet-world"
    station = make_station(tmp_path)
    station.start()
    try:
        assert json.loads(get(station.http_port, "/station.json")[1]) == {"world": "off"}
        assert post(station) == (200, b'{"world": "on"}')
        child = station.world_process
        time.sleep(0.6)  # [cheesecake] must outlive the request thread that asked for it
        assert child.poll() is None and get(station.http_port, "/station.json")[1] == b'{"world": "on"}'
        assert post(station)[1] == b'{"world": "on"}' and station.world_process is child
        localhost = "localhost:%d" % station.http_port
        assert post(station, b'{"on": false}', host=localhost) == (200, b'{"world": "off"}')
        assert child.poll() is not None
        assert post(station, content_type="application/json; charset=utf-8")[1] == b'{"world": "on"}'
        child = station.world_process
    finally:
        station.stop()
    assert child.poll() is not None, "world service outlived the station"
    again = make_station(tmp_path)
    again.start()
    try:
        assert again.world_state() == "on" and again.world_process.poll() is None
    finally:
        again.stop()
    assert len(commands) == 3


@needs_router
def test_world_gets_the_password_in_its_environment_only_in_secure_mode(tmp_path, fake_world):
    commands, binary = fake_world
    binary[0] = tmp_path / "zfleet-world"
    for secure in (False, True):
        station = make_station(tmp_path, world=True, secure=secure)
        station.start()
        password = station.credentials and station.credentials[1]
        station.stop()
    plain, secured = station_module.spawn.environments
    assert plain is None and secured["ZFLEET_PASSWORD"] == password and secured["ZFLEET_USER"] == "zfleet"
    assert not [arg for command in commands for arg in command if password in arg]


@needs_router
def test_world_post_is_refused_from_elsewhere(tmp_path, fake_world):
    commands, binary = fake_world
    binary[0] = tmp_path / "zfleet-world"
    station = make_station(tmp_path)
    station.start()
    try:
        port = station.http_port
        refused = [
            post(station, host="evil.example:%d" % port), post(station, host="127.0.0.1:1"),
            post(station, origin="http://evil.example"), post(station, origin="null"), post(station, origin=""),
            post(station, origin="http://localhost:%d" % port),  # [cheesecake] not the origin of this Host
            post(station, origin="https://127.0.0.1:%d" % port),
        ]
        assert [status for status, _ in refused] == [403] * len(refused)
        assert post(station, content_type="text/plain")[0] == 415
        assert post(station, content_type="")[0] == 415
        for body in (b"", b"[1]", b'{"on": 1}', b"not json"):
            assert post(station, body)[0] == 400, body
        assert post(station, b"x" * 2000)[0] == 413
        assert post(station, path="/station.json")[0] == 404
        assert not commands and station.world_state() == "off"
    finally:
        station.stop()


@needs_router
def test_disabled_or_missing_world_cannot_be_switched_on(tmp_path, fake_world):
    commands, binary = fake_world
    missing = make_station(tmp_path)
    missing.start()
    try:
        assert post(missing) == (200, b'{"world": "missing"}')
    finally:
        missing.stop()
    binary[0] = tmp_path / "zfleet-world"
    disabled = make_station(tmp_path, world=False)
    disabled.start()
    try:
        assert get(disabled.http_port, "/station.json")[1] == b'{"world": "disabled"}'
        assert post(disabled)[0] == 403 and post(disabled, b'{"on": false}')[0] == 403
    finally:
        disabled.stop()
    assert not commands


def test_world_binary_is_looked_up_beside_the_router_then_in_the_build(tmp_path, monkeypatch):
    monkeypatch.setattr(station_module, "ROOT", tmp_path / "repo")
    name = "zfleet-world" + station_module.EXE
    station = Station(bin_dir=tmp_path / "bin")
    assert station.world_binary() is None
    built = tmp_path / "repo" / "world" / "target" / "release" / name
    built.parent.mkdir(parents=True)
    built.write_bytes(b"")
    assert station.world_binary() == built
    beside = tmp_path / "bin" / name
    beside.parent.mkdir()
    beside.write_bytes(b"")
    assert station.world_binary() == beside.resolve()
