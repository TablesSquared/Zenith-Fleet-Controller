"""`test` camera: a moving bar, no hardware."""
import time

import numpy as np

from ..api import Camera, camera
from . import COMMON


@camera("test")
class TestCamera(Camera):
    DEFAULTS = dict(COMMON)

    def start(self):
        self.w = int(self.cfg.get("width") or 320)
        self.h = int(self.cfg.get("height") or 240)
        self.period = 1.0 / float(self.cfg.get("fps") or COMMON["fps"])
        self.n, self.due = 0, time.monotonic()

    def read(self, timeout=1.0):
        time.sleep(max(0.0, min(self.due - time.monotonic(), timeout)))
        self.due = max(self.due + self.period, time.monotonic())
        img = np.zeros((self.h, self.w, 3), np.uint8)
        img[..., 1] = np.linspace(0, 160, self.w, dtype=np.uint8)
        x = (self.n * 4) % self.w
        img[:, x:x + 8] = 255
        self.n += 1
        return img
