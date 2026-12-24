import math

import numpy as np
import pytest

from zfleet.protocol import check_robot_id, json_bytes, json_loads, pack_frame, pack_scan, pack_tile, unpack_frame, unpack_scan, unpack_tile


def test_robot_id_and_strict_json():
    assert check_robot_id("duck_2") == "duck_2"
    with pytest.raises(ValueError):
        check_robot_id("Bad ID")
    with pytest.raises(ValueError):
        json_bytes({"x": math.inf})
    with pytest.raises(ValueError):
        json_loads(b"NaN")


def test_tile_header_and_compressed_cells_roundtrip():
    cells = np.arange(77, dtype=np.uint8).reshape(7, 11)
    epoch, rev, decoded = unpack_tile(pack_tile(3, 8, cells))
    assert (epoch, rev) == (3, 8)
    np.testing.assert_array_equal(decoded, cells)


def test_scan_centimetres_and_frame_header_roundtrip():
    t, points = unpack_scan(pack_scan(42.5, [[1.234, -2.345], [0, 0]]))
    assert t == 42.5
    np.testing.assert_allclose(points, [[1.23, -2.35], [0, 0]], atol=0.011)
    frame = unpack_frame(pack_frame("jpeg", 4, 10.5, 2, 3, b"jpeg", True))
    assert (frame["codec"], frame["seq"], frame["keyframe"], frame["data"]) == ("jpeg", 4, True, b"jpeg")
