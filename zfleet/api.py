"""Public plugin API. Built-ins and plugins use exactly this."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, Optional

import numpy as np


class Unsupported(Exception):
    """Raised by a driver for something it cannot do. The text reaches the operator."""


@dataclass
class Pose:
    x: float
    y: float
    yaw: float


@dataclass
class MapData:
    # [cheesecake] cells: uint8 (height, width), row 0 = lowest y, 0..100 occupancy, 255 unknown
    resolution: float
    origin: Pose
    cells: np.ndarray


@dataclass
class ScanData:
    # [cheesecake] points: float32 (n, 2) metres, map frame
    t: float
    points: np.ndarray


# [cheesecake] topic -> value type
TOPICS = {
    "pose": Optional[Pose],
    "vel": tuple,           # (vx, vy, wz) measured
    "battery": Optional[float],
    "mode": Optional[str],
    "nav": str,             # idle | active | succeeded | failed | canceled
    "path": list,           # [(x, y), ...]
    "scan": ScanData,
    "map": MapData,
    "extra": dict,          # shown as-is in the inspector
}


class Context:
    """Implemented by the agent (zfleet/agent.py)."""
    robot_id: str
    config: dict
    driver: "Driver"
    log: Any

    def publish(self, suffix: str, data, *, priority: str = "data", drop: bool = True, express: bool = False) -> None: ...
    def watched(self, suffix: str) -> bool: ...
    def query(self, suffix: str, fn: Callable[[str], "dict[str, Any]"]) -> None: ...
    def rpc(self, name: str, fn: Callable[[dict], Any], *, lease: bool = True) -> None: ...
    def on(self, topic: str, fn: Callable[[Any], None]) -> None: ...
    def emit(self, topic: str, value: Any) -> None: ...
    def latest(self, topic: str) -> Any: ...
    def event(self, level: str, text: str) -> None: ...


class _Part:
    # [cheesecake] allowed config keys with default values; {} means any mapping
    DEFAULTS: dict = {}
    REQUIRED: tuple = ()

    def __init__(self, cfg: dict, ctx: Context):
        self.cfg, self.ctx = cfg, ctx

    def start(self) -> None: ...
    def stop(self) -> None: ...


class Driver(_Part):
    MODES: tuple = ()

    def modes(self) -> list:
        return list(self.MODES)

    def drive(self, vx: float, vy: float, wz: float) -> None:
        raise Unsupported("this robot cannot be driven")

    def halt(self) -> None:
        raise NotImplementedError

    def estop(self, active: bool) -> None: ...

    def goal(self, x: float, y: float, yaw: Optional[float]) -> None:
        raise Unsupported("this robot has no navigation")

    def route(self, points: list) -> None:
        raise Unsupported("this robot has no route navigation")

    def cancel(self) -> None: ...

    def set_mode(self, mode: str) -> None:
        raise Unsupported("this robot has no modes")

    def set_pose(self, x: float, y: float, yaw: float) -> None:
        raise Unsupported("this robot cannot be relocalised")


class Module(_Part):
    """A feature that runs beside the driver."""


class Camera(_Part):
    """A frame source. read() blocks until a new BGR frame, or returns None on timeout."""

    def read(self, timeout: float = 1.0) -> Optional[np.ndarray]:
        raise NotImplementedError


REGISTRY: "dict[str, dict[str, type]]" = {"driver": {}, "module": {}, "camera": {}}


def _register(kind: str, name: str):
    def wrap(cls):
        if name in REGISTRY[kind]:
            raise ValueError(f"{kind} '{name}' is already registered")
        REGISTRY[kind][name] = cls
        return cls
    return wrap


def driver(name: str): return _register("driver", name)
def module(name: str): return _register("module", name)
def camera(name: str): return _register("camera", name)
