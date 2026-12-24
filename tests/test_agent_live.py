"""The agent against a real router."""
import json
import threading
import time

import pytest

from conftest import agent_config, needs_router, wait_for
from zfleet.agent import Agent
from zfleet.protocol import json_bytes, json_loads, unpack_tile

pytestmark = [needs_router, pytest.mark.slow]


def test_live_agent_safety_goal_and_map_snapshot(router):
    session = None
    agent = None
    try:
        session = router.session()
        cfg = {"robot": {"id": "live_sim", "name": "Live Sim", "kind": "sim"},
               "connect": [router.address], "limits": {"vx": 0.5, "vy": 0, "wz": 1},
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
        assert rpc("goal", {"op": "pilot", "x": 1.6, "y": 1.0, "yaw": 0})["ok"]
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


def test_video_publishes_decodable_frames_and_stops_when_unwatched(router, monkeypatch):
    import cv2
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

    session = agent = sub = None
    try:
        session = router.session()
        cfg = agent_config("video_test")
        cfg["connect"] = [router.address]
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
        assert agent.ctx._publishers["video/front"][0] == ("background", True, False)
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



class Live:
    """An agent with the sim driver on a real router, its driver calls recorded."""

    def __init__(self, router, robot_id="live", **extra):
        self.id = robot_id
        self.agent = Agent(agent_config(robot_id, connect=[router.address], **extra))
        self.calls = []
        self.thread = threading.Thread(target=self.agent.start, daemon=True)
        self.thread.start()
        assert wait_for(lambda: self.agent._session is not None, 5)
        for name in ("drive", "halt", "cancel", "goal"):
            self._record(name)
        self.seq = 0

    def _record(self, name):
        real = getattr(self.agent.driver, name)

        def wrapper(*args):
            self.calls.append((name, time.perf_counter()))
            return real(*args)
        setattr(self.agent.driver, name, wrapper)

    def since(self, mark):
        return [n for n, t in list(self.calls) if t >= mark]

    def rpc(self, session, name, **params):
        for reply in session.get("zf/%s/rpc/%s" % (self.id, name), payload=json_bytes(params), timeout=2):
            return json_loads(reply.ok.payload.to_bytes())

    def vel(self, session, vx=0.2, op="pilot"):
        self.seq += 1
        session.put("zf/%s/cmd/vel" % self.id, json_bytes({"op": op, "seq": self.seq, "vx": vx, "vy": 0, "wz": 0}))


def alive(session, robot_id):
    return [str(r.ok.key_expr) for r in session.liveliness().get("zf/%s/alive" % robot_id, timeout=1)]


@pytest.mark.parametrize("policy,moving", [("cancel", "teleop"), ("cancel", "goal"), ("continue", "goal")])
def test_router_loss_halts_and_the_agent_comes_back_by_itself(router, policy, moving):
    live = Live(router, safety={"deadman_s": 3, "lease_s": 30, "on_operator_lost": policy})
    session = router.session()
    try:
        assert live.rpc(session, "acquire", op="pilot")["ok"]
        if moving == "teleop":
            live.vel(session)
            assert wait_for(lambda: "drive" in live.since(0))
        else:
            assert live.rpc(session, "goal", op="pilot", x=3, y=1)["ok"]
        cancels = moving == "goal" and policy == "cancel"
        lost = time.perf_counter()
        router.stop()
        # [cheesecake] deadman is 3 s here, so only the link check can explain a quick halt
        assert wait_for(lambda: "halt" in live.since(lost), 1.5), "router loss not noticed"
        assert wait_for(lambda: ("cancel" in live.since(lost)) == cancels, 0.5)
        assert live.agent.safety.operator is None and live.agent.safety.target == (0.0, 0.0, 0.0)
        time.sleep(0.2)
        assert ("cancel" in live.since(lost)) == cancels
        session.close()
        router.start()
        back = time.perf_counter()
        session = router.session()
        assert wait_for(lambda: alive(session, "live"), 8), "not discoverable after the router returned"
        assert wait_for(lambda: list(session.get("zf/live/info", timeout=1)), 3)
        time.sleep(0.3)
        assert "drive" not in live.since(back) and "goal" not in live.since(back)
        live.vel(session)  # [cheesecake] no lease yet: ignored
        time.sleep(0.1)
        assert "drive" not in live.since(back)
        assert live.rpc(session, "acquire", op="pilot")["ok"]
        live.vel(session)
        assert wait_for(lambda: "drive" in live.since(back), 2)
    finally:
        session.close()
        live.agent.stop()


def test_second_agent_with_the_same_id_is_refused(router):
    live = Live(router)
    try:
        other = Agent(agent_config("live", connect=[router.address]))
        with pytest.raises(RuntimeError, match="already alive"):
            other.start()
    finally:
        live.agent.stop()


def test_info_is_published_only_on_change_and_describes_cameras_and_images(router):
    camera = {"id": "front", "name": "Front", "source": "test", "codec": "h264", "width": 64, "height": 48, "fps": 10}
    session = router.session()
    infos, images = [], []
    sub = session.declare_subscriber("zf/live/info", lambda s: infos.append(json_loads(s.payload.to_bytes())))
    live = None
    try:
        live = Live(router, robot={"id": "live", "name": "Live", "kind": "test", "image": "tita"},
                    video={"enabled": True, "cameras": [camera]})
        assert wait_for(lambda: infos, 3)
        time.sleep(0.7)
        assert len(infos) == 1, "info repeated without a change"
        info = infos[0]
        assert info["cameras"] == [{"id": "front", "name": "Front", "codec": "h264", "width": 64, "height": 48, "fps": 10}]
        assert "video_codec" in info["rpcs"] and "video" in info["features"]
        for slot in ("side", "top"):
            reply = list(session.get("zf/live/image/" + slot, timeout=2))[0].ok
            assert str(reply.encoding).startswith("image/svg+xml") and b"<svg" in reply.payload.to_bytes()
            assert len(info["images"][slot]) == 12
        assert info["images"]["side"] != info["images"]["top"]
        assert live.rpc(session, "video_codec", camera="front", codec="jpeg")["ok"]
        assert wait_for(lambda: len(infos) == 2, 2)
        time.sleep(0.5)
        assert len(infos) == 2 and infos[1]["cameras"][0]["codec"] == "jpeg"
    finally:
        sub.undeclare()
        session.close()
        if live:
            live.agent.stop()
