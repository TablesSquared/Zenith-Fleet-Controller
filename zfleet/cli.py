"""Command line interface."""
import argparse
import logging
import signal
import sys
import tempfile
import threading
from pathlib import Path

from . import wizard


def _ports(parser):
    parser.add_argument("--no-open", action="store_true")
    parser.add_argument("--tcp-port", type=int, default=7447)
    parser.add_argument("--ws-port", type=int, default=10000)
    parser.add_argument("--http-port", type=int, default=8080)
    parser.add_argument("--ui-dir", help="built UI folder (default ui/dist, or ZFLEET_UI)")
    world = parser.add_mutually_exclusive_group()
    world.add_argument("--world", dest="world", action="store_true", default=None, help="world layers on; remembered")
    world.add_argument("--no-world", dest="world", action="store_false", help="world layers off; remembered")
    parser.add_argument("--dev-origin", action="append", default=[], metavar="URL",
                        help="also let this UI origin use the websocket, e.g. http://localhost:5173 (Vite)")


def build_parser():
    parser = argparse.ArgumentParser(prog="zfleet")
    sub = parser.add_subparsers(dest="command", required=True)
    station = sub.add_parser("station")
    _ports(station)
    secure = station.add_mutually_exclusive_group()
    secure.add_argument("--secure", action="store_true", default=None, help="require a password; remembered")
    secure.add_argument("--no-secure", dest="secure", action="store_false", help="no password; remembered")
    agent = sub.add_parser("agent")
    agent.add_argument("config")
    agent.add_argument("--set", dest="overrides", action="append", default=[])
    demo = sub.add_parser("demo")
    demo.add_argument("--robots", type=int, default=3)
    _ports(demo)
    wizard.add_arguments(sub.add_parser("new"))
    check = sub.add_parser("check")
    check.add_argument("config")
    check.add_argument("--set", dest="overrides", action="append", default=[])
    check.add_argument("--offline", action="store_true", help="do not open cameras or look at the ROS graph")
    sub.add_parser("setup")
    plugin = sub.add_parser("plugin")
    pn = plugin.add_subparsers(dest="plugin_command", required=True).add_parser("new")
    pn.add_argument("kind", choices=("driver", "module", "camera", "panel"))
    pn.add_argument("name")
    return parser


def _station(args, **extra):
    from .station import Station
    return Station(args.tcp_port, args.http_port, args.ws_port, args.no_open, ui_dir=args.ui_dir, world=args.world,
                   secure=getattr(args, "secure", None), dev_origins=args.dev_origin, **extra)


def _demo_config(i, tcp_port, video):
    image = ("microduck", "biped", "tita")[i % 3]
    video = video and i in (1, 2)
    camera = {"id": "front", "source": "test", "codec": "jpeg", "width": 320, "height": 240, "fps": 10}
    return {"robot": {"id": "demo%d" % (i + 1), "name": "Demo %d" % (i + 1), "kind": "sim",
                      "geo": {"lat": 0, "lng": 0, "heading": 0}, "image": image},
            "connect": ["tcp/127.0.0.1:%d" % tcp_port], "limits": {"vx": 0.8, "vy": 0.5, "wz": 1.5},
            "driver": {"type": "sim", "start": [1 + 0.7 * i, 1.2, 0]}, "nav": {"enabled": True},
            "slam": {"enabled": i < 2, "map_frame": "lab"},
            "video": {"enabled": video, "cameras": [camera] if video else []}}


def _demo(args):
    if args.robots < 1 or args.robots > 32:
        raise ValueError("demo --robots must be in 1..32")
    import importlib.util
    from .agent import Agent
    from .plugins import load_plugins
    load_plugins()
    video = importlib.util.find_spec("cv2") is not None
    if not video:
        logging.getLogger("zfleet").warning("OpenCV missing: demo runs without video")
    stop = threading.Event()
    old = {}
    for name in ("SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"):
        if hasattr(signal, name) and threading.current_thread() is threading.main_thread():
            old[getattr(signal, name)] = signal.signal(getattr(signal, name), lambda *_: stop.set())
    agents, threads = [], []
    # [cheesecake] its own router config: demo ports must not overwrite ~/.zfleet/station.json5
    with tempfile.TemporaryDirectory(prefix="zfleet-demo-") as folder:
        station = _station(args, listen="127.0.0.1", config_path=Path(folder) / "station.json5",
                           settings_path=Path.home() / ".zfleet" / "station-settings.json")
        try:
            station.start()
            for i in range(args.robots):
                agents.append(Agent(_demo_config(i, args.tcp_port, video)))
                threads.append(threading.Thread(target=agents[-1].start, name="zfleet-demo%d" % (i + 1), daemon=True))
                threads[-1].start()
            while not stop.wait(0.2) and any(t.is_alive() for t in threads):
                pass
        finally:
            for a in agents:
                a.stop()
            for t in threads:
                t.join(timeout=3)
            station.stop()
            for number, handler in old.items():
                signal.signal(number, handler)
    return 0


def _run(args):
    if args.command == "station":
        return _station(args).run()
    if args.command == "agent":
        from .agent import run
        return run(args.config, args.overrides)
    if args.command == "demo":
        return _demo(args)
    if args.command == "new":
        return wizard.new(args)
    if args.command == "check":
        return wizard.check(args.config, args.overrides, offline=args.offline)
    if args.command == "setup":
        from .setup_router import install
        return install()
    return wizard.plugin_new(args.kind, args.name)


def main(argv=None):
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    args = build_parser().parse_args(argv)
    try:
        return _run(args)
    except (ValueError, RuntimeError, OSError) as exc:  # [cheesecake] includes ConfigError
        print("error: %s" % exc, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
