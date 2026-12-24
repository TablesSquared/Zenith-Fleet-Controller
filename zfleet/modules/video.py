"""`video` module: one thread per camera, encodes only while somebody is watching."""
from __future__ import annotations

import logging
import threading
import time

from .. import cameras  # noqa: F401  [cheesecake] registers built-in sources
from ..api import REGISTRY, Module, Unsupported, module
from ..protocol import pack_frame

log = logging.getLogger(__name__)
MAX_BYTES = 1_000_000
CODECS = ("jpeg", "h264")


def _nals(data):
    """Annex-B NAL units, each with its start code."""
    starts, i = [], data.find(b"\x00\x00\x01")
    while i >= 0:
        starts.append(i - 1 if i and data[i - 1] == 0 else i)
        i = data.find(b"\x00\x00\x01", i + 3)
    for a, b in zip(starts, starts[1:] + [len(data)]):
        unit = data[a:b]
        yield unit[unit.find(b"\x01") + 1] & 0x1F, unit


class JpegEncoder:
    def __init__(self, cfg):
        import cv2
        self.cv2, self.quality = cv2, int(cfg.get("quality", 80))

    def encode(self, img, force):
        ok, out = self.cv2.imencode(".jpg", img, [self.cv2.IMWRITE_JPEG_QUALITY, self.quality])
        if not ok:
            raise RuntimeError("JPEG encode failed")
        return out.tobytes(), True


class H264Encoder:
    def __init__(self, cfg):
        import av
        self.av, self.cfg, self.ctx, self.headers, self.pts = av, cfg, None, b"", 0
        self.every = min(float(cfg.get("keyframe_s", 1.0)), 1.0)
        self.name = cfg.get("encoder") or "libx264"
        av.CodecContext.create(self.name, "w")  # [cheesecake] fail early on a bad encoder name

    def _open(self, w, h):
        from fractions import Fraction
        fps = max(1, round(float(self.cfg.get("fps") or 15)))
        ctx = self.av.CodecContext.create(self.name, "w")
        ctx.width, ctx.height, ctx.pix_fmt = w, h, "yuv420p"
        ctx.time_base, ctx.framerate = Fraction(1, fps), Fraction(fps, 1)
        ctx.bit_rate = int(self.cfg.get("bitrate", 1500000))
        ctx.gop_size = max(1, int(fps * self.every))
        ctx.max_b_frames = 0
        options = {"profile": "baseline", "bf": "0"}
        if self.name == "libx264":
            options.update(preset="ultrafast", tune="zerolatency")
            options["forced-idr"] = "1"
            options["x264-params"] = "repeat-headers=1:annexb=1:scenecut=0"
        options.update({k: str(v) for k, v in (self.cfg.get("encoder_options") or {}).items()})
        ctx.options = options
        self.ctx, self.size, self.pts, self.last_key = ctx, (w, h), 0, float("-inf")

    def encode(self, img, force):
        img = img[:img.shape[0] & ~1, :img.shape[1] & ~1]  # [cheesecake] yuv420p needs even sides
        size = (img.shape[1], img.shape[0])
        if self.ctx is None or size != self.size:
            self._open(*size)
        frame = self.av.VideoFrame.from_ndarray(img.copy(order="C"), format="bgr24").reformat(format="yuv420p")
        frame.pts = self.pts
        self.pts += 1
        now = time.monotonic()
        # [cheesecake] by wall time too: a slow camera must not stretch the GOP past 1 s
        if force or now - self.last_key >= self.every * 0.9:
            frame.pict_type = self.av.video.frame.PictureType.I
        data = b"".join(bytes(p) for p in self.ctx.encode(frame))
        if not data:
            return None
        units = list(_nals(data))
        key = any(t == 5 for t, _ in units)
        headers = b"".join(u for t, u in units if t in (7, 8))
        if headers:
            self.headers = headers
        if key:
            self.last_key = now
            if not headers:  # [cheesecake] some hardware encoders send SPS/PPS only once
                data = (self.headers or bytes(self.ctx.extradata or b"")) + data
        return data, key


ENCODERS = {"jpeg": JpegEncoder, "h264": H264Encoder}


class _Stream:
    def __init__(self, cfg, ctx):
        self.cfg, self.ctx = cfg, ctx
        self.id = str(cfg.get("id") or "camera")
        self.suffix = f"video/{self.id}"
        source = cfg.get("source")
        if source not in REGISTRY["camera"]:
            raise ValueError(f"camera {self.id}: unknown source '{source}'")
        self.cls = REGISTRY["camera"][source]
        self.cfg = {**self.cls.DEFAULTS, **cfg}
        self.codec = self.cfg.get("codec", "jpeg")
        if self.codec not in CODECS:
            raise ValueError(f"camera {self.id}: codec must be jpeg or h264")
        self.seq = 0
        self.thread = threading.Thread(target=self.run, name="zfleet-" + self.suffix, daemon=True)

    def run(self):
        stop = self.ctx.stop_video
        cam = encoder = None
        lost, backoff, force = False, 0.5, True
        while not stop.is_set():
            if not self.ctx.watched(self.suffix):
                cam, encoder = self._close(cam), None
                stop.wait(0.1)
                continue
            try:
                if cam is None:
                    cam = self.cls(self.cfg, self.ctx)
                    cam.start()
                    last_frame, due, force = time.monotonic(), 0.0, True
                img = cam.read(0.5)
                now = time.monotonic()
                if img is None:
                    if now - last_frame > 3.0:
                        raise OSError("no frames for 3 s")
                    continue
                last_frame = now
                if lost:
                    self.ctx.event("info", f"camera {self.id} recovered")
                    lost, backoff = False, 0.5
                fps = float(self.cfg.get("fps") or 0)
                if fps and now < due:
                    continue
                if fps:
                    due = max(due + 1 / fps, now + 0.5 / fps)  # [cheesecake] tolerate camera jitter
                if encoder is None or encoder[0] != self.codec:
                    encoder, force = self._encoder(), True
                force = self._send(encoder, img, force)
            except Exception as e:
                if not lost:
                    lost = True
                    self.ctx.event("warn", f"camera {self.id} lost: {e}")
                    log.warning("camera %s: %s", self.id, e)
                cam, encoder = self._close(cam), None
                stop.wait(backoff)
                backoff = min(backoff * 2, 10.0)
        self._close(cam)

    def _close(self, cam):
        if cam is not None:
            try:
                cam.stop()
            except Exception:
                log.exception("camera %s: stop failed", self.id)
        return None

    def _encoder(self):
        codec = self.codec
        try:
            return codec, ENCODERS[codec](self.cfg)
        except Exception as e:
            if codec == "jpeg":
                raise
            self.ctx.event("error", f"camera {self.id}: H.264 unavailable ({e}), using JPEG")
            self.codec = "jpeg"
            return "jpeg", JpegEncoder(self.cfg)

    def _send(self, encoder, img, force):
        """Returns whether the next frame must be a keyframe."""
        w, h = int(self.cfg.get("width") or 0), int(self.cfg.get("height") or 0)
        if w and h and (img.shape[1], img.shape[0]) != (w, h):
            import cv2
            img = cv2.resize(img, (w, h))
        captured = time.time()
        codec, enc = encoder
        out = enc.encode(img, force)
        if out is None:
            return force
        data, key = out
        self.seq = (self.seq + 1) & 0xFFFFFFFF
        if len(data) > MAX_BYTES:  # [cheesecake] seq still advanced, so viewers see the gap
            self.ctx.event("warn", f"camera {self.id}: {len(data)} byte frame over 1 MB dropped")
            return True
        height, width = img.shape[:2]
        if codec == "h264":
            width, height = width & ~1, height & ~1
        self.ctx.publish(self.suffix, pack_frame(codec, self.seq, captured, width, height, data, key),
                         priority="background", drop=True)
        return False


class _StreamContext:
    """The real context plus this module's stop flag."""

    def __init__(self, ctx, stop):
        self._ctx, self.stop_video = ctx, stop

    def __getattr__(self, name):
        return getattr(self._ctx, name)


@module("video")
class Video(Module):
    DEFAULTS = {"enabled": False, "cameras": []}

    def __init__(self, cfg, ctx):
        super().__init__(cfg, ctx)
        self._stop = threading.Event()
        shared = _StreamContext(ctx, self._stop)
        self.streams = {}
        for entry in cfg.get("cameras") or []:
            stream = _Stream(entry, shared)
            if stream.id in self.streams:
                raise ValueError(f"duplicate camera id '{stream.id}'")
            self.streams[stream.id] = stream

    def start(self):
        self.ctx.rpc("video_codec", self._set_codec, lease=False)
        for stream in self.streams.values():
            stream.thread.start()

    def stop(self):
        self._stop.set()
        for stream in self.streams.values():
            if stream.thread.is_alive():
                stream.thread.join(3)

    def _set_codec(self, params):
        stream = self.streams.get(params.get("camera"))
        codec = params.get("codec")
        if stream is None:
            raise Unsupported(f"no camera '{params.get('camera')}'")
        if codec not in CODECS:
            raise Unsupported("codec must be jpeg or h264")
        stream.codec = codec
        return {"codec": codec}
