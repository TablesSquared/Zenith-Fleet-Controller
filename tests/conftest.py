import json
import os
import socket
import threading
import time
from pathlib import Path

import pytest

from zfleet.station import spawn

BIN = Path.home() / ".zfleet" / "bin"
ZENOHD = BIN / ("zenohd.exe" if os.name == "nt" else "zenohd")
needs_router = pytest.mark.skipif(not ZENOHD.exists(), reason="zenohd is not installed; run zfleet setup")


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_for(check, timeout=3.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = check()
        if value:
            return value
        time.sleep(0.01)
    return check()


class Router:
    def __init__(self, folder):
        self.port = free_port()
        self.address = "tcp/127.0.0.1:%d" % self.port
        self.config = folder / "router.json5"
        self.config.write_text(json.dumps({"mode": "router", "listen": {"endpoints": [self.address]},
                                           "scouting": {"multicast": {"enabled": False}}}), encoding="utf-8")
        self.process = None
        self.start()

    def start(self):
        # [cheesecake] spawn(): the router dies with pytest even if pytest is killed
        self.process = spawn([ZENOHD, "-c", self.config], self.config.parent, self.config.parent / "router.log")

        def up():
            try:
                socket.create_connection(("127.0.0.1", self.port), timeout=0.2).close()
                return True
            except OSError:
                return False
        assert wait_for(up, 5), "router did not start"

    def stop(self):
        self.process.kill()
        self.process.wait(timeout=5)

    def session(self):
        import zenoh
        config = zenoh.Config()
        config.insert_json5("connect/endpoints", json.dumps([self.address]))
        config.insert_json5("mode", '"client"')
        return zenoh.open(config)


@pytest.fixture
def router(tmp_path):
    r = Router(tmp_path)
    yield r
    r.stop()


class FakeDriver:
    """Records (name, args, time). Set `gate[name]` to an Event to make that call hang."""

    def __init__(self):
        self.calls, self.gate, self.fail = [], {}, {}
        self.lock = threading.Lock()

    def _call(self, name, *args):
        with self.lock:
            self.calls.append((name, args, time.perf_counter()))
        if name in self.gate:
            self.gate[name].wait(10)
        if self.fail.get(name):
            self.fail[name] -= 1
            raise RuntimeError(name + " broke")

    def names(self, since=0.0):
        with self.lock:
            return [n for n, _, t in self.calls if t >= since]

    def times(self, name, since=0.0):
        with self.lock:
            return [t for n, _, t in self.calls if n == name and t >= since]

    def start(self): pass
    def stop(self): self._call("stop")
    def drive(self, vx, vy, wz): self._call("drive", vx, vy, wz)
    def halt(self): self._call("halt")
    def estop(self, active): self._call("estop", active)
    def cancel(self): self._call("cancel")
    def goal(self, x, y, yaw): self._call("goal", x, y, yaw)
    def route(self, points): self._call("route", points)
    def set_mode(self, mode): self._call("set_mode", mode)
    def set_pose(self, x, y, yaw): self._call("set_pose", x, y, yaw)
    def modes(self): return ["idle", "stand"]


def agent_config(robot_id="core_test", **extra):
    cfg = {"robot": {"id": robot_id, "name": "Test", "kind": "test"},
           "limits": {"vx": 1, "vy": 1, "wz": 1},
           "safety": {"deadman_s": 0.3, "lease_s": 30, "on_operator_lost": "cancel"},
           "driver": {"type": "sim"}, "nav": {"enabled": True}, "slam": {"enabled": True}}
    cfg.update(extra)
    return cfg


class Core:
    """An agent with its real threads and RPC table, a fake driver and no network."""

    def __init__(self, **extra):
        from zfleet.agent import Agent
        self.agent = Agent(agent_config(**extra))
        self.driver = FakeDriver()
        self.agent.driver = self.agent.ctx.driver = self.driver
        self.agent._register()
        self.agent._start_threads()
        self.seq = 0

    def rpc(self, method, /, **params):
        return self.agent.ctx.call_rpc(method, json.dumps(params).encode())

    def vel(self, vx=0.2, op="pilot", seq=None, **extra):
        self.seq = self.seq + 1 if seq is None else seq
        self.agent.ctx.emit("cmd/vel", dict({"op": op, "seq": self.seq, "vx": vx, "vy": 0, "wz": 0}, **extra))

    def hold(self, seconds, vx=0.2, op="pilot"):
        end = time.perf_counter() + seconds
        while time.perf_counter() < end:
            self.vel(vx, op)
            time.sleep(0.05)


@pytest.fixture
def core():
    made = []

    def make(**extra):
        made.append(Core(**extra))
        assert made[-1].rpc("acquire", op="pilot", name="Pilot")["ok"]
        return made[-1]
    yield make
    for c in made:
        for gate in c.driver.gate.values():
            gate.set()
        c.agent.stop()
