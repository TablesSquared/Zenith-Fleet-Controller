import json
import os
import signal
import socket
import subprocess
import threading
import time
from pathlib import Path

import pytest


def _free_port():
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    return port


def test_live_agent_safety_goal_and_map_snapshot(tmp_path):
    root = Path.home() / ".zfleet" / "bin"
    router = root / ("zenohd.exe" if os.name == "nt" else "zenohd")
    if not router.exists():
        pytest.skip("zenohd binary is not installed; run zfleet setup")
    import zenoh
    from zfleet.agent import Agent
    from zfleet.protocol import json_bytes, json_loads, unpack_tile

    port = _free_port()
    cfg_path = tmp_path / "router.json5"
    cfg_path.write_text(json.dumps({"mode": "router", "listen": {"endpoints": ["tcp/127.0.0.1:%d" % port]},
                                   "scouting": {"multicast": {"enabled": False}}}), encoding="utf-8")
    proc = subprocess.Popen([str(router), "-c", str(cfg_path)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    session = None
    agent = None
    try:
        time.sleep(0.4)
        zcfg = zenoh.Config()
        zcfg.insert_json5("connect/endpoints", json.dumps(["tcp/127.0.0.1:%d" % port]))
        zcfg.insert_json5("mode", '"client"')
        session = zenoh.open(zcfg)
        cfg = {"robot": {"id": "live_sim", "name": "Live Sim", "kind": "sim"},
               "connect": ["tcp/127.0.0.1:%d" % port], "limits": {"vx": 0.5, "vy": 0, "wz": 1},
               "safety": {"deadman_s": 0.3, "lease_s": 30, "on_operator_lost": "cancel"},
               "driver": {"type": "sim", "start": [1, 1, 0]}, "nav": {"enabled": True},
               "slam": {"enabled": True, "map_frame": "lab"}, "video": {"enabled": False}}
        agent = Agent(cfg)
        thread = threading.Thread(target=agent.start, daemon=True)
        thread.start()
        time.sleep(0.8)

        def rpc(name, params, timeout=2):
            done, replies = threading.Event(), []
            session.get("zf/live_sim/rpc/" + name, lambda r: (replies.append(r), done.set()),
                        payload=json_bytes(params), timeout=timeout)
            assert done.wait(timeout), "RPC timed out: " + name
            reply = replies[0]
            assert reply.ok is not None, str(reply.err)
            return json_loads(reply.ok.payload.to_bytes())

        assert rpc("acquire", {"op": "pilot", "name": "Pilot"})["ok"]
        assert rpc("ping", {})["ok"]
        session.put("zf/live_sim/cmd/vel", json_bytes({"op": "pilot", "seq": 1, "vx": 0.2, "vy": 0, "wz": 0}), express=True)
        time.sleep(0.08)
        assert agent.driver.x > 1.0
        time.sleep(0.35)
        assert agent.safety.target == (0.0, 0.0, 0.0)
        assert rpc("estop", {})["ok"]
        refused = rpc("goal", {"op": "pilot", "x": 2, "y": 1, "yaw": 0})
        assert not refused["ok"] and "estop" in refused["error"]
        assert rpc("estop_reset", {"op": "pilot"})["ok"]
        session.put("zf/live_sim/cmd/vel", json_bytes({"op": "pilot", "seq": 2, "vx": 0, "vy": 0, "wz": 0}))
        time.sleep(0.08)
        assert rpc("goal", {"op": "pilot", "x": 2.0, "y": 1.0, "yaw": 0})["ok"]
        deadline = time.monotonic() + 8
        while agent.driver.nav == "active" and time.monotonic() < deadline:
            time.sleep(0.05)
        assert agent.driver.nav == "succeeded"
        meta = []
        done = threading.Event()
        session.get("zf/live_sim/map/meta", lambda r: (meta.append(r), done.set()), timeout=2)
        assert done.wait(2) and meta[0].ok is not None
        map_meta = json_loads(meta[0].ok.payload.to_bytes())
        assert map_meta["tile"] == 64
        tile_replies = []
        complete = threading.Event()
        session.get("zf/live_sim/map/tile/**", lambda r: tile_replies.append(r), timeout=2)
        time.sleep(0.5)
        count = sum(1 for r in tile_replies if r.ok is not None)
        expected = ((map_meta["width"] + 63) // 64) * ((map_meta["height"] + 63) // 64)
        assert count == expected
        assert all(unpack_tile(r.ok.payload.to_bytes())[0] == map_meta["epoch"] for r in tile_replies if r.ok is not None)
    finally:
        if agent:
            agent.stop()
        if session:
            session.close()
        proc.terminate()
        try:
            proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            proc.kill()


class _Driver:
    def __init__(self, block=None):
        self.calls = []
        self.block = block
        self.lock = threading.Lock()
    def start(self): pass
    def stop(self):
        with self.lock: self.calls.append(("stop", time.monotonic()))
    def drive(self, vx, vy, wz):
        if self.block: self.block.wait(5)
        with self.lock: self.calls.append(("drive", time.monotonic()))
    def halt(self):
        with self.lock: self.calls.append(("halt", time.monotonic()))
    def cancel(self):
        with self.lock: self.calls.append(("cancel", time.monotonic()))
    def goal(self, x, y, yaw): pass
    def modes(self): return []


def _agent_cfg(robot_id="control_test"):
    return {"robot": {"id": robot_id, "name": "Test", "kind": "test"},
            "limits": {"vx": 1, "vy": 1, "wz": 1},
            "safety": {"deadman_s": 0.3, "lease_s": 30, "on_operator_lost": "cancel"},
            "driver": {"type": "sim"}, "nav": {"enabled": True}}


def _start_core(agent, driver):
    agent.driver = driver
    agent.ctx.driver = driver
    agent._driver_thread = threading.Thread(target=agent._driver_loop, daemon=True)
    agent._driver_thread.start()
    agent._control = threading.Thread(target=agent._control_loop, daemon=True)
    agent._control.start()


def test_held_teleop_repeats_and_blocked_publish_does_not_delay_deadman():
    agent = __import__("zfleet.agent", fromlist=["Agent"]).Agent(_agent_cfg())
    driver = _Driver()
    _start_core(agent, driver)
    entered = threading.Event()
    def block(*args, **kwargs):
        entered.set()
        time.sleep(5)
    agent.ctx.publish = block
    agent.ctx.publish_queued("info", {})
    assert entered.wait(1)
    try:
        agent.safety.acquire("pilot")
        t0 = time.monotonic()
        agent.safety.velocity("pilot", 1, 0.2, 0, 0)
        time.sleep(0.35)
        with driver.lock:
            assert len([x for x in driver.calls if x[0] == "drive"]) >= 3
        time.sleep(0.2)
        with driver.lock:
            halts = [t for name, t in driver.calls if name == "halt"]
        assert halts and halts[0] - (t0 + 0.3) < 0.1
    finally:
        agent.stop()


def test_stuck_driver_does_not_stop_safety_loop():
    release = threading.Event()
    agent = __import__("zfleet.agent", fromlist=["Agent"]).Agent(_agent_cfg("stuck_test"))
    driver = _Driver(release)
    _start_core(agent, driver)
    try:
        agent.safety.acquire("pilot")
        agent.safety.velocity("pilot", 1, 0.5, 0, 0)
        time.sleep(0.35)
        assert agent._driver_stuck
        assert agent.ctx.state()["extra"]["driver_stuck"] is True
        assert agent.safety.target == (0.0, 0.0, 0.0)
    finally:
        release.set()
        agent.stop()


def test_estop_repeats_halt_at_agent_level():
    agent = __import__("zfleet.agent", fromlist=["Agent"]).Agent(_agent_cfg("estop_test"))
    driver = _Driver()
    _start_core(agent, driver)
    try:
        agent._estop({})
        time.sleep(0.16)
        with driver.lock:
            halts = [name for name, _ in driver.calls if name == "halt"]
        assert len(halts) >= 2
    finally:
        agent.stop()


def test_video_publishes_decodable_frames_and_stops_when_unwatched(tmp_path, monkeypatch):
    root = Path.home() / ".zfleet" / "bin"
    router = root / ("zenohd.exe" if os.name == "nt" else "zenohd")
    if not router.exists():
        pytest.skip("zenohd binary is not installed; run zfleet setup")
    import cv2
    import zenoh
    from zfleet.agent import Agent
    from zfleet.cameras.test import TestCamera
    from zfleet.protocol import unpack_frame

    counts = {"read": 0, "stop": 0}
    original_read, original_stop = TestCamera.read, TestCamera.stop
    def read(self, timeout=1.0):
        frame = original_read(self, timeout)
        counts["read"] += 1
        return frame
    def stop(self):
        counts["stop"] += 1
        return original_stop(self)
    monkeypatch.setattr(TestCamera, "read", read)
    monkeypatch.setattr(TestCamera, "stop", stop)

    port = _free_port()
    cfg_path = tmp_path / "video-router.json5"
    cfg_path.write_text(json.dumps({"mode": "router", "listen": {"endpoints": ["tcp/127.0.0.1:%d" % port]},
                                   "scouting": {"multicast": {"enabled": False}}}), encoding="utf-8")
    proc = subprocess.Popen([str(router), "-c", str(cfg_path)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    session = agent = sub = None
    try:
        time.sleep(0.4)
        zcfg = zenoh.Config()
        zcfg.insert_json5("connect/endpoints", json.dumps(["tcp/127.0.0.1:%d" % port]))
        zcfg.insert_json5("mode", '"client"')
        session = zenoh.open(zcfg)
        cfg = _agent_cfg("video_test")
        cfg["connect"] = ["tcp/127.0.0.1:%d" % port]
        cfg["video"] = {"enabled": True, "cameras": [{"id": "front", "source": "test", "codec": "jpeg", "width": 64, "height": 48, "fps": 10}]}
        frames = []
        got_frame = threading.Event()
        def on_frame(sample):
            frame = unpack_frame(sample.payload.to_bytes())
            decoded = cv2.imdecode(__import__("numpy").frombuffer(frame["data"], dtype="uint8"), cv2.IMREAD_COLOR)
            if decoded is not None:
                frames.append(frame)
                got_frame.set()
        sub = session.declare_subscriber("zf/video_test/video/front", on_frame)
        agent = Agent(cfg)
        agent_thread = threading.Thread(target=agent.start, daemon=True)
        agent_thread.start()
        assert got_frame.wait(3), "no decodable video frame arrived; reads=%r" % counts
        assert frames[0]["codec"] == "jpeg" and frames[0]["width"] == 64
        assert agent.ctx._publisher_qos["video/front"] == ("background", True, False)
        sub.undeclare()
        sub = None
        stop_deadline = time.monotonic() + 2
        while counts["stop"] == 0 and time.monotonic() < stop_deadline:
            time.sleep(0.05)
        count_after_stop = counts["read"]
        time.sleep(0.25)
        assert counts["stop"] >= 1
        assert counts["read"] == count_after_stop
    finally:
        if sub:
            sub.undeclare()
        if agent:
            agent.stop()
        if session:
            session.close()
        proc.terminate()
        try:
            proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            proc.kill()


def test_cli_new_accepts_wizard_flags_and_writes_requested_config(tmp_path):
    from zfleet.cli import main
    out = tmp_path / "new_robot.yaml"
    rc = main(["new", "--yes", "--name", "Wizard Robot", "--id", "wizard_robot", "--driver", "sim",
               "--mode", "slam", "--out", str(out)])
    assert rc == 0
    assert out.exists()
    from zfleet.config import load
    cfg = load(out)
    assert cfg["robot"]["id"] == "wizard_robot"


def test_station_serves_ui_plugins_and_real_websocket_session(tmp_path):
    root = Path.home() / ".zfleet" / "bin"
    if not (root / ("zenohd.exe" if os.name == "nt" else "zenohd")).exists():
        pytest.skip("zenohd binary is not installed; run zfleet setup")
    import urllib.request
    import zenoh
    from zfleet.station import Station
    tcp, ws, http = _free_port(), _free_port(), _free_port()
    plugins = tmp_path / "plugins"
    plugins.mkdir()
    (plugins / "speed.js").write_text("export default 1", encoding="utf-8")
    station = Station(tcp, http, ws, True, plugin_dir=plugins, config_path=tmp_path / "station.json5")
    station.start()
    session = None
    try:
        time.sleep(0.5)
        with urllib.request.urlopen("http://127.0.0.1:%d/" % http, timeout=2) as response:
            assert response.status == 200 and b"<html" in response.read().lower()
        with urllib.request.urlopen("http://127.0.0.1:%d/plugins.json" % http, timeout=2) as response:
            assert json.loads(response.read()) == ["/plugins/speed.js"]
        cfg = zenoh.Config()
        cfg.insert_json5("connect/endpoints", json.dumps(["ws/127.0.0.1:%d" % ws]))
        cfg.insert_json5("mode", '"client"')
        session = zenoh.open(cfg)
        assert session.info.routers_zid
    finally:
        if session:
            session.close()
        process = station.process
        station.stop()
        assert process is not None and process.poll() is not None
