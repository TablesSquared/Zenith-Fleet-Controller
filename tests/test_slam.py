import numpy as np

from zfleet.api import MapData, Pose, ScanData
from zfleet.modules.slam import Slam
from zfleet.protocol import unpack_tile


class Ctx:
    def __init__(self): self.handlers, self.queries, self.pubs, self.watch, self.robot_id = {}, {}, [], set(), "a"
    def on(self, topic, fn): self.handlers[topic] = fn
    def query(self, topic, fn): self.queries[topic] = fn
    def publish(self, suffix, data, **kwargs): self.pubs.append((suffix, data, kwargs))
    def watched(self, suffix): return suffix == "map/tile/**" or suffix == "scan"


def test_tile_diff_epoch_rev_and_snapshot_query():
    ctx = Ctx()
    slam = Slam({"map_frame": "lab", "scan_hz": 10}, ctx)
    slam.start()
    cells = np.zeros((65, 66), np.uint8)
    m = MapData(0.1, Pose(0, 0, 0), cells)
    ctx.handlers["map"](m)
    tiles = [entry for entry in ctx.pubs if entry[0].startswith("map/tile/")]
    assert len(tiles) == 4
    assert all(unpack_tile(blob)[0] == 1 for _, blob, _ in tiles)
    ctx.pubs.clear()
    ctx.handlers["map"](m)
    assert not ctx.pubs
    cells[64, 65] = 100
    ctx.handlers["map"](MapData(0.1, Pose(0, 0, 0), cells))
    changed = [e for e in ctx.pubs if e[0] == "map/tile/1/1"]
    assert len(changed) == 1 and unpack_tile(changed[0][1])[1] == 2
    assert ctx.queries["map/meta"]("x")["epoch"] == 1
    assert len(ctx.queries["map/tile/**"]("zf/a/map/tile/**")) == 4


def test_scan_decimation_and_rate_limit():
    ctx = Ctx()
    slam = Slam({"scan_hz": 100, "scan_stride": 2}, ctx)
    slam.start()
    scan = ScanData(1, np.arange(20, dtype=np.float32).reshape(10, 2))
    ctx.handlers["scan"](scan)
    ctx.handlers["scan"](scan)
    assert len([x for x in ctx.pubs if x[0] == "scan"]) == 1
