"""Configuration loading and validation."""
import copy
import difflib
import hashlib
import math
import os
from pathlib import Path

import yaml

DEFAULTS = {
    "robot": {"id": "robot", "name": "Robot", "kind": "robot", "color": None, "footprint_radius": 0.2, "geo": None, "image": "generic", "image_top": None},
    "connect": ["tcp/127.0.0.1:7447"],
    "limits": {"vx": 0.5, "vy": 0.5, "wz": 1.0},
    "safety": {"deadman_s": 0.3, "lease_s": 3.0, "on_operator_lost": "cancel"},
    "driver": {"type": "sim"}, "nav": {"enabled": False}, "slam": {"enabled": False},
    "video": {"enabled": False, "cameras": []}, "modules": {}, "zenoh": {},
}
TOP_KEYS = tuple(DEFAULTS)


class ConfigError(ValueError):
    pass


def _number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _merge(base, extra):
    out = copy.deepcopy(base)
    for key, val in (extra or {}).items():
        if isinstance(out.get(key), dict) and isinstance(val, dict):
            out[key] = _merge(out[key], val)
        else:
            out[key] = copy.deepcopy(val)
    return out


def _expand(v):
    if isinstance(v, dict):
        return {k: _expand(x) for k, x in v.items()}
    if isinstance(v, list):
        return [_expand(x) for x in v]
    if isinstance(v, str):
        import re
        return re.sub(r"\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}", lambda m: os.environ.get(m.group(1), m.group(2) or ""), v)
    return v


def _read(path, stack):
    p = Path(path).expanduser().resolve()
    if p in stack:
        raise ConfigError("extends: cycle at " + str(p))
    try:
        data = yaml.safe_load(p.read_text(encoding="utf-8")) or {}
    except (OSError, yaml.YAMLError) as exc:
        raise ConfigError("config: " + str(exc))
    if not isinstance(data, dict):
        raise ConfigError("config: expected a mapping")
    robot = data.get("robot")
    if isinstance(robot, dict):
        for image_key in ("image", "image_top"):
            value = robot.get(image_key)
            if isinstance(value, str) and value and not value.startswith("zfleet/images/"):
                q = Path(value).expanduser()
                if not q.is_absolute() and Path(value).suffix:
                    robot[image_key] = str((p.parent / q).resolve())
    parent = data.pop("extends", None)
    if parent:
        q = Path(os.path.expandvars(str(parent)))
        if not q.is_absolute():
            q = p.parent / q
        data = _merge(_read(q, stack + (p,)), data)
    return _expand(data)


def _unknown(path, key, valid):
    near = difflib.get_close_matches(str(key), [str(x) for x in valid], n=1, cutoff=0.45)
    msg = path + ": unknown key " + str(key)
    if near:
        msg += "; did you mean " + near[0] + "?"
    raise ConfigError(msg)


def _check_part(section, cfg, registry, label):
    if not isinstance(cfg, dict):
        raise ConfigError(label + ": expected a mapping")
    kind = cfg.get("type") or cfg.get("source")
    if not kind:
        return
    cls = registry.get(kind)
    if cls is None:
        _unknown(label + ".type", kind, registry)
    defaults = getattr(cls, "DEFAULTS", {})
    allowed = set(defaults) | {"type", "source"}
    for key in cfg:
        if key not in allowed:
            _unknown(label, key, allowed)
    for key in getattr(cls, "REQUIRED", ()):
        if key not in cfg and key not in defaults:
            raise ConfigError(label + "." + key + ": required")
    for key, default in defaults.items():
        if key not in cfg:
            continue
        value = cfg[key]
        if default is None or default == {}:
            if default == {} and not isinstance(value, dict):
                raise ConfigError(label + "." + key + ": expected a mapping")
        elif isinstance(default, bool):
            if not isinstance(value, bool):
                raise ConfigError(label + "." + key + ": expected boolean")
        elif isinstance(default, (int, float)):
            if not isinstance(value, (int, float)) or isinstance(value, bool):
                raise ConfigError(label + "." + key + ": expected number")
        elif not isinstance(value, type(default)):
            raise ConfigError(label + "." + key + ": expected " + type(default).__name__)


def validate(cfg):
    if not isinstance(cfg, dict):
        raise ConfigError("config: expected a mapping")
    for key in cfg:
        if key not in TOP_KEYS:
            _unknown("config", key, TOP_KEYS)
    out = _merge(DEFAULTS, cfg)
    from .protocol import check_robot_id
    robot = out["robot"]
    if not isinstance(robot, dict):
        raise ConfigError("robot: expected a mapping")
    for key in robot:
        if key not in DEFAULTS["robot"]:
            _unknown("robot", key, DEFAULTS["robot"])
    try:
        check_robot_id(robot.get("id"))
    except ValueError as exc:
        raise ConfigError(str(exc))
    for k in ("name", "kind"):
        if not isinstance(robot.get(k), str) or not robot[k]:
            raise ConfigError("robot." + k + ": expected non-empty string")
    if robot.get("color") is not None and not isinstance(robot["color"], str):
        raise ConfigError("robot.color: expected string or null")
    for key in ("image", "image_top"):
        if robot.get(key) is not None and not isinstance(robot[key], str):
            raise ConfigError("robot." + key + ": expected string or null")
    geo = robot.get("geo")
    if geo is not None:
        if not isinstance(geo, dict):
            raise ConfigError("robot.geo: expected mapping or null")
        for key in geo:
            if key not in ("lat", "lng", "heading"):
                _unknown("robot.geo", key, ("lat", "lng", "heading"))
        for key in ("lat", "lng", "heading"):
            value = geo.get(key)
            bounds = {"lat": (-90, 90), "lng": (-180, 180), "heading": (0, 360)}[key]
            if not _number(value) or not bounds[0] <= value <= bounds[1]:
                raise ConfigError("robot.geo." + key + ": expected finite value in range")
    if not _number(robot["footprint_radius"]) or robot["footprint_radius"] <= 0:
        raise ConfigError("robot.footprint_radius: expected positive number")
    for group in ("limits", "safety"):
        if not isinstance(out[group], dict):
            raise ConfigError(group + ": expected a mapping")
        for k in out[group]:
            if k not in DEFAULTS[group]:
                _unknown(group, k, DEFAULTS[group])
    for k in DEFAULTS["limits"]:
        v = out["limits"].get(k)
        if not _number(v) or not 0 <= v <= 100:
            raise ConfigError("limits." + k + ": expected finite number in [0, 100]")
    s = out["safety"]
    for k in ("deadman_s", "lease_s"):
        if not _number(s[k]) or not 0 < s[k] <= 3600:
            raise ConfigError("safety." + k + ": expected number in (0, 3600]")
    if s["on_operator_lost"] not in ("cancel", "continue"):
        raise ConfigError("safety.on_operator_lost: expected cancel or continue")
    if not isinstance(out["connect"], list) or not all(isinstance(x, str) for x in out["connect"]):
        raise ConfigError("connect: expected list of strings")
    for section in ("driver", "nav", "slam", "video", "modules", "zenoh"):
        if not isinstance(out[section], dict):
            raise ConfigError(section + ": expected a mapping")
    from .drivers import load_builtins
    from .modules import load_builtins as load_module_builtins
    load_builtins()
    load_module_builtins()
    from .api import REGISTRY
    _check_part("driver", out["driver"], REGISTRY["driver"], "driver")
    for section in ("nav", "slam", "video"):
        if "enabled" in out[section] and not isinstance(out[section]["enabled"], bool):
            raise ConfigError(section + ".enabled: expected boolean")
    for camera in out["video"].get("cameras", []):
        _check_part("camera", camera, REGISTRY["camera"], "video.cameras")
    if not isinstance(out["modules"], dict):
        raise ConfigError("modules: expected a mapping")
    for name, part in out["modules"].items():
        _check_part("module", dict(part, type=name) if isinstance(part, dict) else part,
                    REGISTRY["module"], "modules." + name)
    return out


def load(path, overrides=()):
    raw = _merge(DEFAULTS, _read(path, ()))
    for override in overrides or ():
        if "=" not in override:
            raise ConfigError("override: expected dotted.key=value")
        dotted, raw_value = override.split("=", 1)
        try:
            value = yaml.safe_load(raw_value)
        except yaml.YAMLError as exc:
            raise ConfigError(dotted + ": " + str(exc))
        parts = dotted.split(".")
        target = raw
        for part in parts[:-1]:
            if part not in target or not isinstance(target[part], dict):
                _unknown("config", part, target)
            target = target[part]
        target[parts[-1]] = value
    return validate(raw)


def image_data(value, top=False):
    """Return validated image bytes, MIME type, short hash, or an error."""
    if value is None:
        return None, None, None, None
    builtins = Path(__file__).resolve().parent / "images"
    if value.startswith("zfleet/images/"):
        candidate = builtins / value.split("/", 2)[-1]
    elif Path(value).suffix.lower() in (".png", ".webp", ".jpg", ".jpeg", ".svg"):
        candidate = Path(value).expanduser()
    else:
        name = value + ("-top" if top else "") + ".svg"
        candidate = builtins / name
    try:
        data = candidate.read_bytes()
    except OSError as exc:
        return None, None, None, "image file unavailable: " + str(candidate)
    if len(data) > 512 * 1024:
        return None, None, None, "image exceeds 512 KB: " + str(candidate)
    lower = candidate.suffix.lower()
    signatures = {
        ".png": (data.startswith(b"\x89PNG\r\n\x1a\n"), "image/png"),
        ".webp": (len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP", "image/webp"),
        ".jpg": (data.startswith(b"\xff\xd8\xff"), "image/jpeg"),
        ".jpeg": (data.startswith(b"\xff\xd8\xff"), "image/jpeg"),
        ".svg": (b"<svg" in data[:4096].lower(), "image/svg+xml"),
    }
    if lower not in signatures or not signatures[lower][0]:
        return None, None, None, "image extension or content signature is invalid: " + str(candidate)
    mime = signatures[lower][1]
    return data, mime, hashlib.sha256(data).hexdigest()[:12], None
