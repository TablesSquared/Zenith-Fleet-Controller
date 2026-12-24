# [cheesecake] video module with a fake context and the test camera
import threading
import time
from types import SimpleNamespace as NS

import numpy as np
import pytest

pytest.importorskip("cv2")

from zfleet.api import REGISTRY, Camera, Unsupported, camera  # noqa: E402
from zfleet.cameras import COMMON, Slot  # noqa: E402
from zfleet.cameras.ros_image import image_to_bgr  # noqa: E402
from zfleet.modules import video  # noqa: E402
from zfleet.protocol import unpack_frame  # noqa: E402


class Ctx:
    robot_id, config = "r", {}

    def __init__(self):
        self.frames, self.events, self.rpcs, self.on_air = [], [], {}, False

    def watched(self, suffix):
        return self.on_air

    def publish(self, suffix, data, **qos):
        assert qos == {"priority": "background", "drop": True}
        self.frames.append(unpack_frame(data))

    def rpc(self, name, fn, lease=True):
        assert lease is False
        self.rpcs[name] = fn

    def event(self, level, text):
        self.events.append((level, text))


def wait(cond, timeout=10.0):
    end = time.monotonic() + timeout
    while not cond():
        assert time.monotonic() < end, "timed out"
        time.sleep(0.02)


def start(codec, **extra):
    ctx = Ctx()
    cam = {"id": "c", "source": "test", "codec": codec, "width": 160, "height": 120, "fps": 20, **extra}
    mod = video.Video({"cameras": [cam]}, ctx)
    mod.start()
    return ctx, mod


def test_idle_until_watched_then_jpeg_and_codec_switch():
    ctx, mod = start("jpeg")
    try:
        time.sleep(0.3)
        assert not ctx.frames
        ctx.on_air = True
        wait(lambda: len(ctx.frames) >= 3)
        assert ctx.frames[0]["codec"] == "jpeg" and ctx.frames[0]["data"][:2] == b"\xff\xd8"
        with pytest.raises(Unsupported):
            ctx.rpcs["video_codec"]({"camera": "nope", "codec": "jpeg"})
        ctx.on_air = False
        time.sleep(0.3)
        n = len(ctx.frames)
        time.sleep(0.3)
        assert len(ctx.frames) == n
    finally:
        mod.stop()


def test_h264_stream_decodes_from_first_keyframe():
    av = pytest.importorskip("av")
    ctx, mod = start("h264")
    try:
        ctx.on_air = True
        wait(lambda: len(ctx.frames) >= 45)
        ctx.on_air = False
        time.sleep(0.3)
        n = len(ctx.frames)
        ctx.on_air = True  # [cheesecake] a returning viewer gets a keyframe first
        wait(lambda: len(ctx.frames) > n)
        assert ctx.frames[n]["keyframe"]
    finally:
        mod.stop()
    frames = ctx.frames[:n]
    assert frames[0]["keyframe"]
    keys = [f for f in frames if f["keyframe"]]
    assert len(keys) >= 2
    assert max(b["capture_t"] - a["capture_t"] for a, b in zip(keys, keys[1:])) <= 1.1
    for f in keys:
        types = [t for t, _ in video._nals(f["data"])]
        assert 7 in types and 8 in types and 5 in types
    sps = next(u for t, u in video._nals(keys[0]["data"]) if t == 7)
    assert sps[sps.find(b"\x01") + 2] == 66  # [cheesecake] profile_idc baseline
    dec = av.CodecContext.create("h264", "r")
    out = [p for f in frames for p in dec.decode(av.Packet(f["data"]))] + dec.decode(None)
    assert len(out) == len(frames) and (out[0].width, out[0].height) == (160, 120)


def test_oversize_dropped_and_lost_camera_reopens():
    ctx = Ctx()
    stream = video._Stream({"id": "c", "source": "test"}, ctx)
    big = NS(encode=lambda img, force: (b"x" * 1_000_001, True))
    assert stream._send(("jpeg", big), np.zeros((2, 2, 3), np.uint8), True) is True
    assert not ctx.frames and ctx.events[0][0] == "warn" and stream.seq == 1

    fails = [1]

    @camera("flaky")
    class Flaky(Camera):
        DEFAULTS = dict(COMMON)

        def read(self, timeout=1.0):
            if fails:
                fails.pop()
                raise OSError("unplugged")
            time.sleep(0.05)
            return np.zeros((8, 8, 3), np.uint8)

    ctx = Ctx()
    ctx.on_air = True
    mod = video.Video({"cameras": [{"id": "f", "source": "flaky"}]}, ctx)
    try:
        mod.start()
        wait(lambda: ctx.frames)
        assert [e[0] for e in ctx.events] == ["warn", "info"]
    finally:
        mod.stop()
        del REGISTRY["camera"]["flaky"]


def test_slot_and_ros_image_conversion():
    s = Slot()
    s.put(1)
    s.put(2)
    assert s.take(0) == 2 and s.take(0) is None
    msg = NS(encoding="bgr8", width=2, height=1, step=8, data=bytes([1, 2, 3, 4, 5, 6, 0, 0]))
    assert image_to_bgr(msg).tolist() == [[[1, 2, 3], [4, 5, 6]]]
    msg = NS(encoding="rgb8", width=1, height=1, step=3, data=bytes([1, 2, 3]))
    assert image_to_bgr(msg).tolist() == [[[3, 2, 1]]]
    with pytest.raises(ValueError):
        image_to_bgr(NS(encoding="32FC1"))
