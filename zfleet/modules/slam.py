"""Map and scan wire publisher with a queryable in-memory snapshot."""
import math
import threading
import time

import numpy as np

from ..api import Module, module
from ..protocol import pack_tile, pack_scan


@module("slam")
class Slam(Module):
    DEFAULTS = {"enabled": True, "map_frame": "map", "scan_hz": 10, "scan_stride": 1}

    def __init__(self, cfg, ctx):
        super().__init__(cfg, ctx)
        self.epoch = 0
        self.meta = None
        self.tiles = {}
        self.revs = {}
        self._last_scan = 0.0
        self._lock = threading.RLock()
        self._stop = threading.Event()

    def start(self):
        self.ctx.on("map", self._map)
        self.ctx.on("scan", self._scan)
        self.ctx.query("map/meta", self._query_meta)
        self.ctx.query("map/tile/**", self._query_tile)

    def stop(self):
        self._stop.set()

    def _query_meta(self, key):
        with self._lock:
            return {k: v for k, v in self.meta.items() if not k.startswith("_")} if self.meta else {}

    def _query_tile(self, key):
        with self._lock:
            suffix = key.split("/zf/", 1)[-1]
            parts = suffix.split("/")
            if len(parts) >= 4 and parts[-1] not in ("*", "**"):
                try:
                    return self.tiles[(int(parts[-2]), int(parts[-1]))][0]
                except (ValueError, KeyError):
                    return None
            return [("zf/%s/map/tile/%d/%d" % (self.ctx.robot_id, tx, ty), blob)
                    for (tx, ty), (blob, _) in self.tiles.items()]

    def _map(self, value):
        cells = np.asarray(value.cells, dtype=np.uint8)
        height, width = cells.shape
        origin = value.origin
        signature = (width, height, float(value.resolution), origin.x, origin.y, origin.yaw, self.cfg.get("map_frame", "map"))
        with self._lock:
            new_epoch = self.meta is None or self.meta.get("_signature") != signature
            if new_epoch:
                self.epoch += 1
                self.revs.clear()
                self.tiles.clear()
            self.meta = {"frame": signature[-1], "resolution": signature[2], "width": width, "height": height,
                         "origin": {"x": origin.x, "y": origin.y, "yaw": origin.yaw}, "tile": 64,
                         "epoch": self.epoch, "_signature": signature}
            changed = []
            for ty in range((height + 63) // 64):
                for tx in range((width + 63) // 64):
                    tile = cells[ty * 64:min(height, (ty + 1) * 64), tx * 64:min(width, (tx + 1) * 64)].copy()
                    key = (tx, ty)
                    old = self.tiles.get(key)
                    if old is None or not np.array_equal(old[1], tile):
                        rev = self.revs.get(key, 0) + 1
                        self.revs[key] = rev
                        payload = pack_tile(self.epoch, rev, tile)
                        self.tiles[key] = (payload, tile)
                        changed.append((key, payload))
            if new_epoch:
                meta = {k: v for k, v in self.meta.items() if not k.startswith("_")}
                self.ctx.publish("map/meta", meta, drop=False)
            if self.ctx.watched("map/tile/**"):
                for (tx, ty), payload in changed:
                    self.ctx.publish("map/tile/%d/%d" % (tx, ty), payload, priority="data_low", drop=False)

    def _scan(self, value):
        rate = float(self.cfg.get("scan_hz", 10))
        now = time.monotonic()
        if not self.ctx.watched("scan") or now - self._last_scan < 1 / max(rate, 0.01):
            return
        stride = max(1, int(self.cfg.get("scan_stride", 1)))
        self._last_scan = now
        self.ctx.publish("scan", pack_scan(value.t, value.points[::stride]), priority="data_low", drop=True)
