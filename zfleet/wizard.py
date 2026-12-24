"""`zfleet new`, `zfleet check` and `zfleet plugin new`.

For the CLI:
  add_arguments(parser); args = parser.parse_args(); new(args) -> exit code
  check(path, overrides, offline=False) -> exit code
  plugin_new(kind, name) -> exit code, kind = driver | module | camera | panel
"""
from __future__ import annotations

import argparse
import difflib
import importlib
import importlib.util
import os
import re
import sys
import time
from pathlib import Path

import yaml

from . import config
from .api import REGISTRY
from .protocol import ROBOT_ID

MODES = ("slam", "webcam", "both")


def add_arguments(parser):
    parser.add_argument("--name")
    parser.add_argument("--id", help="a-z 0-9 _ -")
    parser.add_argument("--kind", default="generic")
    parser.add_argument("--router", help="control PC address, e.g. 192.168.1.10")
    parser.add_argument("--mode", choices=MODES, help="SLAM, webcam or both")
    parser.add_argument("--driver", choices=("ros2", "basic", "sim"))
    parser.add_argument("--motors", choices=("print", "gpio", "serial"), help="basic driver only")
    parser.add_argument("--namespace", help="ROS namespace, {id} = robot id")
    parser.add_argument("--vx", type=float)
    parser.add_argument("--vy", type=float)
    parser.add_argument("--wz", type=float)
    parser.add_argument("--camera", action="append", help="source[:device or topic]; repeatable")
    parser.add_argument("--geo", help="lat,lng,heading of the map origin (optional)")
    parser.add_argument("--discover", action="store_true", help="propose topics from the running ROS 2 graph")
    parser.add_argument("--out", help="default configs/<id>.yaml")
    parser.add_argument("--force", action="store_true", help="overwrite an existing file")
    parser.add_argument("--yes", action="store_true", help="never ask, use defaults")
    return parser


# [cheesecake] ---- new ----

def _answer(args, key, question, default, ask):
    value = getattr(args, key, None)
    if value is None and ask:
        value = input(f"{question} [{'' if default is None else default}]: ").strip() or None
    return default if value is None else value


def _router(address):
    if "/" in address:
        return address
    return f"tcp/{address}" if re.search(r":\d+$", address) else f"tcp/{address}:7447"


def _geo(text):
    if not text:
        return None
    lat, lng, heading = (float(v) for v in str(text).split(","))
    if not (-90 <= lat <= 90 and -180 <= lng <= 180 and 0 <= heading < 360):
        raise ValueError("geo: lat -90..90, lng -180..180, heading 0..359")
    return {"lat": lat, "lng": lng, "heading": heading}


def _camera(spec, index):
    source, _, target = spec.partition(":")
    cam = {"id": "front" if index == 0 else f"cam{index + 1}", "source": source, "codec": "h264",
           "width": 640, "height": 480, "fps": 15}
    if source == "webcam":
        cam["device"] = int(target) if target.isdigit() else target or index
    elif source == "ros_image":
        cam["topic"] = target or "image_raw"
    return cam


def propose(topics, actions=()):
    """topics and actions: [(name, [types])]. Returns (driver sections, image topics)."""
    def pick(entries, type_end, *hints):
        names = sorted((n for n, types in entries if any(t.endswith(type_end) for t in types)), key=len)
        for hint in hints:
            for name in names:
                if name.endswith(hint):
                    return name
        return names[0] if names and not hints else None

    out = {}
    for section, type_end, hints in (
            ("odom", "/Odometry", ()), ("map", "/OccupancyGrid", ("/map",)), ("scan", "/LaserScan", ()),
            ("path", "/Path", ("/plan",)), ("battery", "/BatteryState", ()),
            ("initial_pose", "/PoseWithCovarianceStamped", ("initialpose",))):
        name = pick(topics, type_end, *hints)
        if name:
            out[section] = {"topic": name}
    for kind, type_end in (("Twist", "/Twist"), ("TwistStamped", "/TwistStamped")):
        name = pick(topics, type_end, "/cmd_vel", "cmd_vel")
        if name:
            out["cmd_vel"] = {"topic": name, "type": kind}
            break
    nav = {key: pick(actions, end) for key, end in
           (("action", "/NavigateToPose"), ("route_action", "/NavigateThroughPoses"))}
    if nav["action"]:
        out["nav"] = nav
    images = [n for n, types in topics if any(t.endswith(("/Image", "/CompressedImage")) for t in types)]
    return out, sorted(images, key=len)


def discover(wait=2.0):
    from .drivers.ros2 import create_node, destroy_node
    node = create_node("zfleet_discover")
    try:
        from rclpy.action import get_action_names_and_types
        time.sleep(wait)
        return propose(node.get_topic_names_and_types(), get_action_names_and_types(node))
    finally:
        destroy_node(node)


def _block(comment, data):
    return f"# [cheesecake] {comment}\n" + yaml.safe_dump(data, sort_keys=False, default_flow_style=None, width=100)


def render(cfg):
    notes = {
        "robot": "identity; geo is null or {lat, lng, heading} of the map origin",
        "connect": "Zenoh router on the control PC", "limits": "m/s, m/s, rad/s; all above 0",
        "safety": "enforced on the robot", "driver": "topics and actions; null disables a part",
        "nav": "goals and routes", "slam": "map and scan; same map_frame = shared map",
        "video": "camera streaming",
    }
    return "\n".join(_block(note, {key: cfg[key]}) for key, note in notes.items() if key in cfg)


def build(args, ask=False, found=None):
    name = _answer(args, "name", "Robot name", "Robot 1", ask)
    rid = _answer(args, "id", "Robot id", re.sub(r"[^a-z0-9_-]+", "_", name.lower()).strip("_")[:32] or "robot1", ask)
    if not ROBOT_ID.fullmatch(rid):
        raise ValueError("id: expected [a-z0-9_-]{1,32}")
    router = _answer(args, "router", "Router (control PC) IP", "127.0.0.1", ask)
    mode = _answer(args, "mode", "SLAM, webcam or both", "webcam" if args.driver == "basic" else "both", ask)
    if mode not in MODES:
        raise ValueError("mode: expected slam, webcam or both")
    driver = _answer(args, "driver", "Driver (ros2, basic or sim)", "ros2", ask)
    basic = driver == "basic"  # [cheesecake] two motors: no strafing, no map
    limits = {k: 0.0 if basic and k == "vy" else float(_answer(args, k, f"Max {k}", d, ask))
              for k, d in (("vx", 0.3), ("vy", 0.3), ("wz", 1.0))}
    geo = _geo(_answer(args, "geo", "Map origin lat,lng,heading (optional)", None, ask))
    found_driver, images = found or ({}, [])
    slam, video = mode != "webcam" and not basic, mode != "slam"
    cameras = []
    if video:
        specs = args.camera
        if not specs:
            default = f"ros_image:{images[0]}" if images else "webcam:0"
            text = input(f"Cameras, comma separated source[:device or topic] [{default}]: ") if ask else ""
            specs = [s.strip() for s in text.split(",") if s.strip()] or [default]
        cameras = [_camera(s, i) for i, s in enumerate(specs)]
        if basic:
            for cam in cameras:
                cam["codec"] = "jpeg"  # [cheesecake] a Pi 5 has no hardware H.264 encoder

    drv = {"type": driver}
    if basic:
        kind = _answer(args, "motors", "Motors (print, gpio or serial)", "print", ask)
        motors = {"type": kind}
        if kind == "gpio":  # [cheesecake] BCM pins, same as configs/raspberry-pi.yaml
            motors.update(left={"forward": 5, "backward": 6, "enable": 12, "invert": False},
                          right={"forward": 16, "backward": 20, "enable": 13, "invert": False})
        elif kind == "serial":
            motors.update(port="/dev/ttyUSB0", baud=115200)
        drv.update(motors=motors, wheel_separation=0.15, max_wheel_speed=0.5)
    if driver == "ros2":
        drv["namespace"] = _answer(args, "namespace", "ROS namespace", "", ask)
        drv.update(cmd_vel={"topic": "cmd_vel", "type": "Twist"}, odom={"topic": "odom"},
                   pose={"source": "tf" if slam else "odom", "map_frame": "map", "base_frame": "base_link"})
        if slam:
            drv.update(map={"topic": "map"}, scan={"topic": "scan"}, path={"topic": "plan"},
                       nav={"action": "navigate_to_pose", "route_action": "navigate_through_poses"},
                       initial_pose={"topic": "initialpose"})
        for key, value in found_driver.items():
            if slam or key in ("cmd_vel", "odom", "battery"):
                drv[key] = value
    return {
        "robot": {"id": rid, "name": name, "kind": args.kind, "footprint_radius": 0.2, "geo": geo},
        "connect": [_router(router)], "limits": limits,
        "safety": {"deadman_s": 0.3, "lease_s": 3.0, "on_operator_lost": "cancel"},
        "driver": drv, "nav": {"enabled": slam}, "slam": {"enabled": slam, "map_frame": "map"},
        "video": {"enabled": video, "cameras": cameras},
    }


def new(args) -> int:
    if not hasattr(args, "yes"):  # [cheesecake] the CLI passes the flags through as a plain list
        args = add_arguments(argparse.ArgumentParser(prog="zfleet new")).parse_args(getattr(args, "args", []))
    ask = not args.yes and sys.stdin is not None and sys.stdin.isatty()
    found = None
    if args.discover:
        try:
            found = discover()
            print("Proposed from the ROS graph (check them):", found[0], "cameras:", found[1])
        except Exception as e:
            print(f"Discovery failed, using default names: {e}")
    try:
        cfg = build(args, ask, found)
        out = Path(args.out or Path("configs") / f"{cfg['robot']['id']}.yaml")
        out.parent.mkdir(parents=True, exist_ok=True)
        with open(out, "w" if args.force else "x", encoding="utf-8", newline="\n") as f:
            f.write(render(cfg))
    except FileExistsError:
        print(f"{out} exists. Use --force to overwrite or --out for another name.")
        return 1
    except (ValueError, OSError, EOFError) as e:
        print(f"Error: {e}")
        return 1
    print(f"Wrote {out}. Next: zfleet check {out}")
    return 0


# [cheesecake] ---- check ----

def load_parts(folder="plugins/agent"):
    """Register built-ins and drop-ins so their keys can be validated. Returns problems."""
    problems = []
    for name in ("cameras", "drivers.ros2", "drivers.sim", "modules.video", "modules.telemetry", "modules.slam"):
        try:
            importlib.import_module("." + name, __package__)
        except ImportError as e:
            problems.append(f"built-in {name} not loaded: {e}")
    for path in sorted(Path(folder).glob("*.py")):
        key = f"zfleet_plugin_{path.stem}"
        if key in sys.modules:
            continue
        try:
            spec = importlib.util.spec_from_file_location(key, path)
            sys.modules[key] = mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
        except Exception as e:
            sys.modules.pop(key, None)
            problems.append(f"plugin {path} failed to load: {e}. Fix or remove it.")
    return problems


def _installed(name):
    return importlib.util.find_spec(name) is not None


def static_problems(cfg):
    """(problem, fix) pairs that the loader does not catch."""
    out = []
    drv, video = cfg["driver"], cfg["video"]
    if drv.get("type") == "ros2":
        from .drivers.ros2 import problems, sections
        out += [(p, "see configs/template.yaml") for p in problems(drv)]
        if not out:
            parts = sections(drv)
            if cfg["slam"].get("enabled") and "map" not in parts:
                out.append(("slam is enabled but driver.map has no topic", "set driver.map.topic"))
            if cfg["nav"].get("enabled") and "nav" not in parts:
                out.append(("nav is enabled but driver.nav has no action", "set driver.nav.action"))
        if not _installed("rclpy"):
            out.append(("rclpy is not importable", "source /opt/ros/<distro>/setup.bash on the robot"))
    if video.get("enabled"):
        cameras = video.get("cameras") or []
        if not cameras:
            out.append(("video is enabled but has no cameras", "add one under video.cameras"))
        ids = [str(c.get("id") or "") for c in cameras]
        for cam, cid in zip(cameras, ids):
            if not re.fullmatch(r"[a-zA-Z0-9_-]+", cid) or ids.count(cid) > 1:
                out.append((f"camera id '{cid}' is missing, repeated or has odd characters", "give each a unique id"))
            if not cam.get("source"):
                out.append((f"camera '{cid}' has no source", "set source: webcam, ros_image or test"))
            if cam.get("codec", "jpeg") not in ("jpeg", "h264"):
                out.append((f"camera '{cid}' codec must be jpeg or h264", "change video.cameras codec"))
            if cam.get("source") == "ros_image" and not cam.get("topic"):
                out.append((f"camera '{cid}' needs a topic", "set topic: <image topic>"))
        if not _installed("cv2"):
            out.append(("OpenCV is missing", "pip install opencv-python-headless"))
        if any(c.get("codec") == "h264" for c in cameras) and not _installed("av"):
            out.append(("PyAV is missing, H.264 will fall back to JPEG", "pip install av"))
    return out


def probe_problems(cfg):
    out = []
    cameras = cfg["video"].get("cameras") or [] if cfg["video"].get("enabled") else []
    for cam in cameras:
        if cam.get("source") != "webcam" or not _installed("cv2"):
            continue
        source = REGISTRY["camera"]["webcam"]({**REGISTRY["camera"]["webcam"].DEFAULTS, **cam}, None)
        try:
            source.start()
            if source.read(5.0) is None:
                out.append((f"camera '{cam.get('id')}' opened but sent no frame", "check the device or URL"))
        except Exception as e:
            out.append((f"camera '{cam.get('id')}': {e}", "set device to a working index, path or URL"))
        finally:
            source.stop()
    if cfg["driver"].get("type") == "ros2" and _installed("rclpy"):
        out += _probe_ros(cfg)
    return out


def _probe_ros(cfg):
    from .drivers.ros2 import create_node, destroy_node, node_names, sections
    namespace, _ = node_names(cfg["driver"], cfg["robot"]["id"])
    parts = sections(cfg["driver"])
    wanted = {f"driver.{k}.topic": v["topic"] for k, v in parts.items()
              if k in ("odom", "map", "scan", "path", "battery") and v.get("topic")}
    if cfg["video"].get("enabled"):
        wanted.update({f"camera {c.get('id')}": c["topic"] for c in cfg["video"].get("cameras") or []
                       if c.get("source") == "ros_image" and c.get("topic")})
    node = create_node("zfleet_check", namespace)
    try:
        time.sleep(2.0)
        live = [n for n, _ in node.get_topic_names_and_types()]
        out = []
        for key, topic in wanted.items():
            full = node.resolve_topic_name(topic)
            if not node.count_publishers(full):
                near = difflib.get_close_matches(full, live, n=1)
                out.append((f"{key}: nothing publishes {full}",
                            f"did you mean {near[0]}?" if near else "start the robot stack or fix the name"))
        return out
    finally:
        destroy_node(node)


def check(path, overrides=(), offline=False) -> int:
    notes = load_parts()
    for note in notes:
        print(f"note: {note}")
    try:
        cfg = config.load(path, overrides or ())
    except config.ConfigError as e:
        print(f"problem: {e}\n  fix: edit {path}; configs/template.yaml lists every key")
        return 1
    found = static_problems(cfg)
    if not offline:
        try:
            found += probe_problems(cfg)
        except Exception as e:
            found.append((f"probe failed: {e}", "retry, or use --offline"))
    for problem, fix in found:
        print(f"problem: {problem}\n  fix: {fix}")
    print(f"{path}: {len(found)} problem(s)" if found else f"{path}: ok")
    return 1 if found else 0


# [cheesecake] ---- plugin new ----

TEMPLATES = {
    "driver": '''from zfleet.api import Driver, driver


@driver("{name}")
class {cls}(Driver):
    DEFAULTS = {{}}  # [cheesecake] your config keys and defaults

    def drive(self, vx, vy, wz):
        self.ctx.log.info("drive %.2f %.2f %.2f", vx, vy, wz)  # [cheesecake] send to the robot here
        self.ctx.emit("vel", (vx, vy, wz))

    def halt(self):
        self.drive(0.0, 0.0, 0.0)
''',
    "module": '''import threading

from zfleet.api import Module, module


@module("{name}")
class {cls}(Module):
    DEFAULTS = {{"period_s": 5.0}}

    def start(self):
        self._stop = threading.Event()
        threading.Thread(target=self._run, daemon=True).start()

    def _run(self):
        while not self._stop.wait(self.cfg.get("period_s", 5.0)):
            self.ctx.event("info", "{name} is alive")

    def stop(self):
        self._stop.set()
''',
    "camera": '''import time

import numpy as np

from zfleet.api import Camera, camera
from zfleet.cameras import COMMON


@camera("{name}")
class {cls}(Camera):
    DEFAULTS = dict(COMMON)

    def read(self, timeout=1.0):
        time.sleep(1 / (self.cfg.get("fps") or 15))
        return np.zeros((240, 320, 3), np.uint8)  # [cheesecake] return a BGR frame
''',
    "panel": '''// [cheesecake] drop-in panel, loaded without a rebuild
export default (api) => {{
  api.definePanel({{
    id: '{name}', title: '{name}', slot: 'right', scope: 'robot',
    mount(el) {{
      const show = () => {{
        const r = api.robots.get().get(api.tabs.active.get());
        el.textContent = r?.state ? `mode: ${{r.state.mode ?? 'unknown'}}` : 'no data';
      }};
      show();
      return api.robots.subscribe(show);
    }},
  }});
}};
''',
}


def plugin_new(kind, name, root=".") -> int:
    if kind not in TEMPLATES or not re.fullmatch(r"[a-z][a-z0-9_]*", name):
        print("usage: kind = driver | module | camera | panel, name = a-z, 0-9, _ (letter first)")
        return 1
    folder, ext = ("plugins/ui", "js") if kind == "panel" else ("plugins/agent", "py")
    out = Path(root) / folder / f"{name}.{ext}"
    out.parent.mkdir(parents=True, exist_ok=True)
    cls = "".join(p.title() for p in name.split("_"))
    try:
        with open(out, "x", encoding="utf-8", newline="\n") as f:
            f.write(TEMPLATES[kind].format(name=name, cls=cls))
    except FileExistsError:
        print(f"{out} already exists")
        return 1
    print(f"Wrote {out}")
    return 0


if __name__ == "__main__":
    sys.exit(new(add_arguments(argparse.ArgumentParser()).parse_args()))
