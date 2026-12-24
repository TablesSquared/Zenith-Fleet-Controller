"""Command line interface."""
import argparse
import logging
import threading
import time
import warnings


def _wizard():
    try:
        from . import wizard
        return wizard
    except ImportError as exc:
        raise RuntimeError("wizard is unavailable: " + str(exc))


def build_parser():
    parser = argparse.ArgumentParser(prog="zfleet")
    sub = parser.add_subparsers(dest="command", required=True)
    station = sub.add_parser("station")
    station.add_argument("--tcp-port", type=int, default=7447)
    station.add_argument("--ws-port", type=int, default=10000)
    station.add_argument("--http-port", type=int, default=8080)
    station.add_argument("--no-open", action="store_true")
    agent = sub.add_parser("agent")
    agent.add_argument("config")
    agent.add_argument("--set", dest="overrides", action="append", default=[])
    demo = sub.add_parser("demo")
    demo.add_argument("--robots", type=int, default=3)
    demo.add_argument("--no-open", action="store_true")
    demo.add_argument("--tcp-port", type=int, default=7447)
    demo.add_argument("--ws-port", type=int, default=10000)
    demo.add_argument("--http-port", type=int, default=8080)
    new = sub.add_parser("new")
    check = sub.add_parser("check")
    check.add_argument("config")
    check.add_argument("--set", dest="overrides", action="append", default=[])
    sub.add_parser("setup")
    plugin = sub.add_parser("plugin")
    ps = plugin.add_subparsers(dest="plugin_command", required=True)
    pn = ps.add_parser("new")
    pn.add_argument("kind", choices=("driver", "module", "panel"))
    pn.add_argument("name")
    return parser


def _demo(args):
    if args.robots < 1 or args.robots > 32:
        raise ValueError("demo --robots must be in 1..32")
    from .agent import Agent
    from .plugins import load_plugins
    from .station import Station
    load_plugins()
    station = Station(args.tcp_port, args.http_port, args.ws_port, args.no_open)
    station.start()
    available_video = "video" in __import__("zfleet.api", fromlist=["REGISTRY"]).REGISTRY["module"]
    if args.robots >= 2 and not available_video:
        warnings.warn("video module unavailable; skipping video in demo")
    if args.robots >= 3 and not available_video:
        warnings.warn("video module unavailable; skipping video in demo")
    agents = []
    threads = []
    fake_geo = {"lat": 0, "lng": 0, "heading": 0}
    for i in range(args.robots):
        include_slam = i == 0 or i == 1
        include_video = (i == 1 or i == 2) and available_video
        image_name = ("microduck", "biped", "tita")[i % 3]
        cfg = {"robot": {"id": "demo%d" % (i + 1), "name": "Demo %d" % (i + 1), "kind": "sim", "geo": fake_geo,
                         "image": image_name, "image_top": image_name},
               "connect": ["tcp/127.0.0.1:%d" % args.tcp_port], "limits": {"vx": 0.8, "vy": 0.5, "wz": 1.5},
               "safety": {"deadman_s": 0.3, "lease_s": 3.0, "on_operator_lost": "cancel"},
               "driver": {"type": "sim", "start": [1 + 0.7 * i, 1.2, 0]}, "nav": {"enabled": True},
               "slam": {"enabled": include_slam, "map_frame": "lab"},
               "video": {"enabled": include_video, "cameras": [{"id": "front", "source": "test", "codec": "jpeg", "width": 320, "height": 240, "fps": 10}] if include_video else []}}
        a = Agent(cfg)
        agents.append(a)
        t = threading.Thread(target=a.start, name="zfleet-demo-" + a.robot_id, daemon=True)
        t.start()
        threads.append(t)
    try:
        while any(t.is_alive() for t in threads):
            time.sleep(0.2)
    except KeyboardInterrupt:
        pass
    finally:
        for a in agents:
            a.stop()
        for t in threads:
            t.join(timeout=3)
        station.stop()
    return 0


def main(argv=None):
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    parser = build_parser()
    probe, _ = parser.parse_known_args(argv)
    if probe.command == "new":
        _wizard().add_arguments(parser._subparsers._group_actions[0].choices["new"])
    args = parser.parse_args(argv)
    if args.command == "station":
        from .station import run
        return run(tcp_port=args.tcp_port, http_port=args.http_port, ws_port=args.ws_port, no_open=args.no_open)
    if args.command == "agent":
        from .agent import run
        return run(args.config, args.overrides)
    if args.command == "demo":
        return _demo(args)
    if args.command == "new":
        return _wizard().new(args)
    if args.command == "check":
        result = _wizard().check(args.config, args.overrides)
        from .config import image_data, load
        try:
            cfg = load(args.config, args.overrides)
            for key, top in (("image", False), ("image_top", True)):
                _, _, _, error = image_data(cfg["robot"].get(key), top)
                if error:
                    print("warning: robot.%s: %s" % (key, error))
        except Exception:
            pass
        return result
    if args.command == "setup":
        from .setup_router import install
        return install()
    if args.command == "plugin" and args.plugin_command == "new":
        return _wizard().plugin_new(args.kind, args.name)
    parser.error("unknown command")


if __name__ == "__main__":
    raise SystemExit(main())
