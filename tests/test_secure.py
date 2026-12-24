import os
import re
import socket
import subprocess
import sys
import threading

import pytest

from conftest import agent_config, needs_router, wait_for
from test_station import make_station
from zfleet import cli, station as station_module
from zfleet.agent import Agent
from zfleet.config import load
from zfleet.station import load_credentials


def handshake(station, origin, host=None):
    """The status line a browser on `origin` would get from the websocket port."""
    lines = ["GET / HTTP/1.1", "Host: %s" % (host or "127.0.0.1:%d" % station.ws_port), "Upgrade: websocket",
             "Connection: Upgrade", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=="]
    if origin:
        lines.append("Origin: " + origin)
    try:
        with socket.create_connection(("127.0.0.1", station.ws_port), 3) as sock:
            sock.sendall(("\r\n".join(lines) + "\r\n\r\n").encode())
            sock.settimeout(3)
            return sock.recv(200).split(b"\r\n")[0]
    except OSError:
        return b""


def ours(station):
    return "http://127.0.0.1:%d" % station.http_port


@pytest.mark.slow
@needs_router
def test_websocket_is_only_for_our_page_also_after_a_router_restart(tmp_path):
    station = make_station(tmp_path, dev_origins=["http://localhost:5173"])
    station.start()
    try:
        config = (tmp_path / "station.json5").read_text()
        host, port = re.search(r'websocket_port: "([\d.]+):(\d+)"', config).groups()
        assert int(port) != station.ws_port and (sys.platform == "darwin" or host != "127.0.0.1")
        for origin in (ours(station), "http://localhost:5173"):
            assert b"101" in handshake(station, origin), origin
        for origin, host_header in (("http://evil.example", None), (None, None), ("http://localhost:5174", None),
                                    (ours(station), "evil.example")):
            assert b"403" in handshake(station, origin, host_header), (origin, host_header)
        old = station.process
        old.kill()
        assert wait_for(lambda: station.process is not old and b"101" in handshake(station, ours(station)), 8)
        assert b"403" in handshake(station, "http://evil.example")
    finally:
        station.stop()
    assert handshake(station, ours(station)) == b""


def robot(tmp_path, station, name, lines=None):
    """An agent from a YAML file holding the lines `zfleet station --secure` prints."""
    path = tmp_path / (name + ".yaml")
    path.write_text("robot: {id: %s, name: T, kind: test}\nconnect: ['tcp/127.0.0.1:%d']\n%s\n"
                    % (name, station.tcp_port, lines or ""), encoding="utf-8")
    return Agent(load(str(path)))


def refusals(*agents):
    """Start them together; each must give up with a message."""
    failed = [None] * len(agents)

    def run(i):
        try:
            agents[i].start()
        except Exception as exc:
            failed[i] = str(exc)
    threads = [threading.Thread(target=run, args=(i,), daemon=True) for i in range(len(agents))]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(15)
    for agent in agents:
        agent.stop()
    assert all(failed), "an agent neither connected nor gave up: %s" % failed
    return failed


@pytest.mark.slow
@needs_router
def test_secure_mode_needs_the_password_and_never_shows_it(tmp_path, monkeypatch, capsys, caplog):
    caplog.set_level("DEBUG")
    monkeypatch.delenv("ZFLEET_PASSWORD", raising=False)
    station = make_station(tmp_path, secure=True)
    station.start()
    try:
        user, password = load_credentials(tmp_path / "credentials")
        printed = capsys.readouterr().out
        lines = printed[printed.index("zenoh:"):].strip()
        assert len(lines.splitlines()) == 2 and "${ZFLEET_PASSWORD}" in lines
        nopass, unset = robot(tmp_path, station, "nopass"), robot(tmp_path, station, "unset", lines)
        monkeypatch.setenv("ZFLEET_PASSWORD", "not-the-password")
        wrong = robot(tmp_path, station, "wrong", lines)
        nopass, unset, wrong = refusals(nopass, unset, wrong)
        assert "wrong or missing password" in nopass and "wrong or missing password" in wrong
        assert "set ZFLEET_PASSWORD" in unset
        monkeypatch.setenv("ZFLEET_PASSWORD", password)
        agent = robot(tmp_path, station, "right", lines)
        thread = threading.Thread(target=agent.start, daemon=True)
        thread.start()
        try:
            assert wait_for(lambda: agent._session and agent._session.info.routers_zid(), 8)
        finally:
            agent.stop()
    finally:
        station.stop()
    seen = printed + capsys.readouterr().out + caplog.text + (tmp_path / "router.log").read_text(errors="replace") \
        + (tmp_path / "station.json5").read_text() + (tmp_path / "station-settings.json").read_text()
    assert password not in seen
    assert "without" not in caplog.text and "any device on the network" not in caplog.text


class NoRouter:
    """Stands in for zenohd where only the written config and the warning matter."""
    code = None

    def poll(self):
        return self.code

    def terminate(self):
        self.code = 0

    def wait(self, timeout=None):
        return self.code


def test_secure_is_remembered_and_an_open_router_is_warned_about(tmp_path, caplog, monkeypatch):
    monkeypatch.setattr(station_module.Station, "_router_path", lambda self: tmp_path)
    monkeypatch.setattr(station_module.Station, "_start_router", lambda self: setattr(self, "process", NoRouter()))
    monkeypatch.setattr(station_module.Station, "_wait_ready", lambda self: None)

    def cycle(**kwargs):
        caplog.clear()
        station = make_station(tmp_path, **kwargs)
        station.start()
        station.stop()
        warned = [r for r in caplog.records if "any device on the network" in r.getMessage()]
        return station.credentials, len(warned), (tmp_path / "station.json5").read_text()

    credentials, warnings, config = cycle()
    assert credentials is None and warnings == 1 and "usrpwd" not in config and "tcp/0.0.0.0:" in config
    first, warnings, config = cycle(secure=True)
    assert first and warnings == 0 and "usrpwd" in config
    assert cycle()[:2] == (first, 0)  # [cheesecake] same password, still secure
    credentials, warnings, config = cycle(listen="127.0.0.1", secure=False)  # [cheesecake] the demo
    assert credentials is None and warnings == 0 and "tcp/127.0.0.1:" in config and "usrpwd" not in config
    assert cycle()[0] == first, "the demo changed the remembered choice"
    assert cycle(secure=False)[:2] == (None, 1) and cycle()[:2] == (None, 1)


def test_credentials_are_private_stable_and_checked(tmp_path):
    path = tmp_path / "credentials"
    user, password = load_credentials(path)
    assert user == "zfleet" and len(password) >= 24 and load_credentials(path) == (user, password)
    if os.name == "nt":
        listed = subprocess.run(["icacls", str(path)], stdout=subprocess.PIPE, universal_newlines=True).stdout
        assert listed.count(":(") == 1, listed
    else:
        assert path.stat().st_mode & 0o777 == 0o600
    path.write_text("garbage", encoding="ascii")
    with pytest.raises(RuntimeError, match="delete it"):
        load_credentials(path)


def test_demo_listens_on_loopback_only(monkeypatch):
    made = []

    class Fake:
        def __init__(self, *args, **kwargs):
            made.append(kwargs)

        def start(self):
            raise RuntimeError("stop here")

        def stop(self):
            pass
    monkeypatch.setattr(station_module, "Station", Fake)
    assert cli.main(["demo", "--no-open"]) == 1
    assert made[0]["listen"] == "127.0.0.1" and not made[0]["secure"]
