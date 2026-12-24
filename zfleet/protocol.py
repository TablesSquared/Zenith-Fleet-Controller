"""Version 1 wire-format helpers."""
import json
import math
import re
import struct
import zlib

ROBOT_ID = re.compile(r"^[a-z0-9_-]{1,32}$")
_TILE = struct.Struct("<IIHH")
_SCAN = struct.Struct("<dII")
_FRAME = struct.Struct("<BBBBIdHHI")


def check_robot_id(robot_id):
    if not isinstance(robot_id, str) or not ROBOT_ID.fullmatch(robot_id):
        raise ValueError("robot.id: expected [a-z0-9_-]{1,32}")
    return robot_id


def json_bytes(value):
    def reject(v):
        if isinstance(v, float) and not math.isfinite(v):
            raise ValueError("JSON numbers must be finite")
        if isinstance(v, dict):
            for k, x in v.items():
                if not isinstance(k, str):
                    raise TypeError("JSON object keys must be strings")
                reject(x)
        elif isinstance(v, (list, tuple)):
            for x in v:
                reject(x)
    reject(value)
    return json.dumps(value, allow_nan=False, separators=(",", ":")).encode("utf-8")


def json_loads(data):
    return json.loads(data.decode("utf-8") if isinstance(data, bytes) else data,
                      parse_constant=lambda x: (_ for _ in ()).throw(ValueError("invalid JSON constant " + x)))


def pack_tile(epoch, rev, cells, level=1):
    import numpy as np
    a = np.asarray(cells, dtype=np.uint8)
    if a.ndim != 2 or not (1 <= a.shape[0] <= 64 and 1 <= a.shape[1] <= 64):
        raise ValueError("tile: expected a 1..64 by 1..64 array")
    return _TILE.pack(int(epoch), int(rev), a.shape[1], a.shape[0]) + zlib.compress(a.tobytes(order="C"), level)


def unpack_tile(data):
    import numpy as np
    if len(data) < _TILE.size:
        raise ValueError("tile: truncated header")
    epoch, rev, w, h = _TILE.unpack_from(data)
    if not (1 <= w <= 64 and 1 <= h <= 64):
        raise ValueError("tile: invalid dimensions")
    raw = zlib.decompress(data[_TILE.size:])
    if len(raw) != w * h:
        raise ValueError("tile: payload length mismatch")
    return epoch, rev, np.frombuffer(raw, dtype=np.uint8).reshape(h, w).copy()


def pack_scan(t, points):
    import numpy as np
    a = np.asarray(points, dtype=float).reshape((-1, 2))
    if not math.isfinite(float(t)) or not np.isfinite(a).all():
        raise ValueError("scan: values must be finite")
    cm = np.clip(np.rint(a * 100), -32768, 32767).astype("<i2")
    return _SCAN.pack(float(t), len(cm), 0) + cm.tobytes()


def unpack_scan(data):
    import numpy as np
    if len(data) < _SCAN.size:
        raise ValueError("scan: truncated header")
    t, n, reserved = _SCAN.unpack_from(data)
    if reserved != 0 or len(data) != _SCAN.size + n * 4:
        raise ValueError("scan: invalid payload length")
    return t, np.frombuffer(data, dtype="<i2", offset=_SCAN.size).reshape(n, 2).astype(float) / 100


def pack_frame(codec, seq, capture_t, width, height, payload, keyframe=False):
    code = {"jpeg": 0, "h264": 1}.get(codec, codec)
    if code not in (0, 1) or len(payload) > 1_000_000:
        raise ValueError("frame: invalid codec or payload over 1 MB")
    return _FRAME.pack(1, code, 1 if keyframe else 0, 0, int(seq), float(capture_t), int(width), int(height), 0) + bytes(payload)


def unpack_frame(data):
    if len(data) < _FRAME.size:
        raise ValueError("frame: truncated header")
    version, codec, flags, reserved, seq, t, w, h, reserved2 = _FRAME.unpack_from(data)
    payload = data[_FRAME.size:]
    if version != 1 or codec not in (0, 1) or reserved or reserved2 or len(payload) > 1_000_000:
        raise ValueError("frame: invalid header or payload")
    return {"version": version, "codec": ("jpeg", "h264")[codec], "keyframe": bool(flags & 1), "seq": seq, "capture_t": t, "width": w, "height": h, "data": payload}
