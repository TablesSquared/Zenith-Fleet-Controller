# [cheesecake] fake EP on localhost speaking the plaintext protocol
import math
import socket
import threading
import time
from pathlib import Path
from types import SimpleNamespace as NS

import pytest

from zfleet import config
from zfleet.api import REGISTRY, Unsupported
from zfleet.plugins import load_plugins

ROOT = Path(__file__).resolve().parents[1]
load_plugins(ROOT)
Driver = REGISTRY["driver"]["robomaster"]
rm = __import__("sys").modules.get(Driver.__module__)
if rm is None:  # [cheesecake] the plugin loader does not register modules in sys.modules
    rm = NS(**Driver.__init__.__globals__)


class FakeEP:
    def __init__(self):
        self.got, self.silent, self.replies, self.conn = [], set(), {
            "chassis speed ?": "1 2 90 0 0 0 0", "robot battery ?": "20", "robot mode ?": "free",
            "chassis position ?": "1 2 0", "chassis attitude ?": "0 0 90"}, None
        self.video_data, self.delay = b"", 0.0
        self.server, self.video = self._listen(), self._listen()
        self.port, self.video_port = self.server.getsockname()[1], self.video.getsockname()[1]
        threading.Thread(target=self._serve, daemon=True).start()
        threading.Thread(target=self._serve_video, daemon=True).start()

    @staticmethod
    def _listen():
        s = socket.socket()
        s.bind(("127.0.0.1", 0))
        s.listen()
        return s

    def _serve(self):
        while True:
            try:
                self.conn = conn = self.server.accept()[0]
                buf = b""
                while True:
                    data = conn.recv(1024)
                    if not data:
                        break
                    *commands, buf = (buf + data).split(b";")
                    for c in commands:
                        text = c.decode()
                        self.got.append(text)
                        time.sleep(self.delay if text != rm.ZERO else 0)
                        if not any(text.startswith(s) for s in self.silent):
                            conn.sendall((self.replies.get(text, "ok") + ";").encode())
            except OSError:
                if self.server.fileno() < 0:
                    return

    def _serve_video(self):
        while True:
            try:
                conn = self.video.accept()[0]
                for i in range(0, len(self.video_data), 1000):
                    conn.sendall(self.video_data[i:i + 1000])
                    time.sleep(0.002)
                time.sleep(3)
                conn.close()
            except OSError:
                if self.video.fileno() < 0:
                    return

    def close(self):
        self.server.close()
        self.video.close()
        if self.conn:
            self.conn.close()


class Ctx:
    robot_id = "ep1"

    def __init__(self):
        self.values, self.events = {}, []

    def emit(self, topic, value):
        self.values[topic] = value

    def event(self, level, text):
        self.events.append((level, text))


def wait(cond, timeout=6.0):
    end = time.monotonic() + timeout
    while not cond():
        assert time.monotonic() < end, "timed out"
        time.sleep(0.01)


def free_udp():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture
def ep():
    fake, ctx = FakeEP(), Ctx()
    drv = Driver({"ip": "127.0.0.1", "cmd_port": fake.port, "video_port": fake.video_port,
                  "push_port": free_udp(), "reply_timeout": 0.5}, ctx)
    drv.start()
    wait(drv.connected.is_set)
    yield fake, drv, ctx
    drv.stop()
    fake.close()


def test_config_loads_through_plugin_loader():
    cfg = config.load(ROOT / "configs" / "robomaster-ep.yaml")
    assert cfg["driver"]["type"] == "robomaster" and cfg["video"]["cameras"][0]["source"] == "robomaster"
    assert cfg["robot"]["geo"] is None and not cfg["slam"]["enabled"]
    with pytest.raises(config.ConfigError):
        config.load(ROOT / "configs" / "robomaster-ep.yaml", ["driver.conection=usb"])


def test_signs_units_and_bad_values():
    assert rm.speed_command(0.5, 0.2, math.pi / 2) == "chassis speed x 0.50 y -0.20 z -90.0"
    assert rm.speed_command(9, -9, -99) == "chassis speed x 3.50 y 3.50 z 600.0"
    assert rm.speed_command(0, 0, 0) == rm.ZERO
    assert rm.parse_push(b"chassis push position 1 2 ;chassis push attitude 0.1 1 nan 3;junk") == {
        "position": [1.0, 2.0], "attitude": [0.1, 1.0, 3.0]}
    for bad in ("", "a b c", "1 nan 2"):
        with pytest.raises(ValueError):
            rm.numbers(bad, 3)


def test_session_telemetry_drive_modes_and_stop(ep):
    fake, drv, ctx = ep
    wait(lambda: {"vel", "battery", "mode"} <= set(ctx.values))
    assert fake.got[:2] == ["command", rm.ZERO]
    assert any(c.startswith("chassis push position on pfreq 10") for c in fake.got)
    assert ctx.values["vel"] == pytest.approx((1.0, -2.0, -math.pi / 2))
    assert ctx.values["battery"] == 0.2 and ctx.values["mode"] == "free"
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.sendto(b"chassis push position 1.5 0.5 ;chassis push attitude 1 2 90 ;",
                 ("127.0.0.1", drv.cfg["push_port"]))
    wait(lambda: "odom_yaw" in ctx.values.get("extra", {}))
    extra = ctx.values["extra"]
    assert (extra["odom_x"], extra["odom_y"]) == (1.5, -0.5) and extra["odom_yaw"] == pytest.approx(-1.571)
    assert "pose" not in ctx.values
    drv.drive(0.3, 0.1, -0.5)
    wait(lambda: "chassis speed x 0.30 y -0.10 z 28.6" in fake.got)
    drv.set_mode("chassis_lead")
    assert "robot mode chassis_lead" in fake.got
    fake.replies["robot mode gimbal_lead"] = "error"
    with pytest.raises(Unsupported):
        drv.set_mode("gimbal_lead")
    with pytest.raises(Unsupported):
        drv.set_mode("fire")
    drv.stop()
    assert fake.got[-2:] == [rm.ZERO, "quit"] and not any("blaster" in c for c in fake.got)


def test_halt_does_not_wait_for_replies(ep):
    fake, drv, ctx = ep
    drv.cfg["reply_timeout"] = 5.0
    time.sleep(0.2)
    fake.silent.add("robot mode free")
    def switch():  # [cheesecake] replies have no id, so the halt's "ok" may answer this one
        try:
            drv.set_mode("free")
        except Unsupported:
            pass

    caller = threading.Thread(target=switch, daemon=True)
    caller.start()
    wait(lambda: "robot mode free" in fake.got)
    drv.drive(1, 0, 0)  # [cheesecake] queued behind the unanswered command, then discarded by halt
    mark = len(fake.got)
    start = time.monotonic()
    drv.halt()
    wait(lambda: rm.ZERO in fake.got[mark:], 1.0)
    assert time.monotonic() - start < 0.5 and not any("x 1.00" in c for c in fake.got)
    fake.conn.shutdown(socket.SHUT_RDWR)  # [cheesecake] release the waiting caller
    caller.join(3)
    assert not caller.is_alive()


def test_repeated_halt_does_not_starve_other_commands(ep):
    fake, drv, ctx = ep
    fake.delay = 0.08  # [cheesecake] slower than the 50 Hz halt repeat
    flooding = threading.Event()

    def flood():
        while not flooding.wait(0.02):
            drv.halt()

    threading.Thread(target=flood, daemon=True).start()
    try:
        time.sleep(0.3)
        drv.set_mode("free")
        drv.video(False)
        assert "stream off" in fake.got
    finally:
        flooding.set()


def test_lost_link_event_and_reconnect(ep):
    fake, drv, ctx = ep
    fake.conn.shutdown(socket.SHUT_RDWR)
    wait(lambda: any(level == "error" for level, _ in ctx.events))
    drv.drive(1, 0, 0)
    wait(lambda: fake.got.count("command") == 2 and drv.connected.is_set())
    time.sleep(0.2)
    assert not any("x 1.00" in c for c in fake.got)
    assert [level for level, _ in ctx.events].count("info") == 2


def test_malformed_replies_warn_then_recover(ep):
    fake, drv, ctx = ep
    fake.replies["chassis speed ?"] = "banana"
    ctx.values.pop("vel", None)
    wait(lambda: any(level == "warn" for level, _ in ctx.events))
    wait(lambda: any(level == "error" for level, _ in ctx.events) or fake.got.count("chassis speed ?") > 8)
    assert "vel" not in ctx.values
    fake.replies["chassis speed ?"] = "0 0 0 0 0 0 0"
    wait(lambda: ctx.values.get("vel") == (0.0, 0.0, 0.0), 12)
    assert [level for level, _ in ctx.events].count("warn") == 1


def test_silent_robot_is_dropped(ep):
    fake, drv, ctx = ep
    fake.silent.add("chassis speed ?")
    wait(lambda: any("no reply" in text for _, text in ctx.events))


def test_camera_decodes_and_switches_stream(ep):
    av = pytest.importorskip("av")
    pytest.importorskip("cv2")
    from zfleet.cameras.test import TestCamera
    from zfleet.modules.video import H264Encoder

    fake, drv, ctx = ep
    source = TestCamera({"width": 160, "height": 120, "fps": 200}, None)
    source.start()
    encoder = H264Encoder({"fps": 15})
    fake.video_data = b"".join(encoder.encode(source.read(), False)[0] for _ in range(20))
    ctx.driver = drv
    cam = REGISTRY["camera"]["robomaster"]({}, ctx)
    cam.start()
    try:
        assert "stream on" in fake.got
        frames = []
        wait(lambda: frames.append(cam.read(0.2)) or frames[-1] is not None)
        assert frames[-1].shape == (120, 160, 3) and av
    finally:
        cam.stop()
    assert fake.got[-1] == "stream off" or "stream off" in fake.got


def test_router_discovery_needs_exactly_one():
    port = free_udp()

    def announce(*ips):
        time.sleep(0.2)
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            for ip in ips:
                s.sendto(f"robot ip {ip};".encode(), ("127.0.0.1", port))

    threading.Thread(target=announce, args=("10.0.0.7", "10.0.0.7"), daemon=True).start()
    assert rm.discover(port, 0.6) == "10.0.0.7"
    threading.Thread(target=announce, args=("10.0.0.7", "10.0.0.8"), daemon=True).start()
    with pytest.raises(OSError, match="set driver.ip"):
        rm.discover(port, 0.6)
