import argparse
import os
from types import SimpleNamespace as NS

import pytest

from zfleet import config, wizard

wizard.load_parts()


def args(*argv):
    return wizard.add_arguments(argparse.ArgumentParser()).parse_args(["--yes", *argv])


def test_new_loads_checks_and_never_overwrites(tmp_path):
    out = tmp_path / "bot.yaml"
    a = args("--id", "bot1", "--name", "Bot: #1", "--router", "10.0.0.5", "--mode", "both",
             "--camera", "test", "--camera", "ros_image:image_raw", "--out", str(out))
    assert wizard.new(a) == 0
    cfg = config.load(out)
    assert cfg["connect"] == ["tcp/10.0.0.5:7447"] and cfg["robot"]["name"] == "Bot: #1"
    assert [c["source"] for c in cfg["video"]["cameras"]] == ["test", "ros_image"]
    assert cfg["robot"]["geo"] is None and "# [cheesecake]" in out.read_text(encoding="utf-8")
    assert wizard.new(a) == 1
    a.force = True
    assert wizard.new(a) == 0


def test_modes_geo_and_bad_input(tmp_path):
    slam = wizard.build(args("--mode", "slam"))
    assert slam["video"] == {"enabled": False, "cameras": []} and slam["driver"]["nav"]
    cam = wizard.build(args("--mode", "webcam", "--geo", "0,0,90"))
    assert not cam["slam"]["enabled"] and "map" not in cam["driver"]
    assert cam["robot"]["geo"] == {"lat": 0.0, "lng": 0.0, "heading": 90.0}
    assert wizard.new(args("--id", "Bad Id", "--out", str(tmp_path / "x.yaml"))) == 1
    assert wizard.new(args("--geo", "99,0,0", "--out", str(tmp_path / "x.yaml"))) == 1


def test_interactive_questions(monkeypatch):
    answers = iter(["My Bot", "", "192.168.0.2", "webcam", "sim", "0.2", "", "", "", "test"])
    monkeypatch.setattr("builtins.input", lambda _: next(answers))
    a = args()
    cfg = wizard.build(a, ask=True)
    assert cfg["robot"]["id"] == "my_bot" and cfg["limits"]["vx"] == 0.2 and cfg["driver"] == {"type": "sim"}


def test_propose():
    topics = [("/a/cmd_vel", ["geometry_msgs/msg/Twist"]), ("/a/map", ["nav_msgs/msg/OccupancyGrid"]),
              ("/a/global_costmap/costmap", ["nav_msgs/msg/OccupancyGrid"]),
              ("/a/scan", ["sensor_msgs/msg/LaserScan"]), ("/a/image", ["sensor_msgs/msg/Image"])]
    found, images = wizard.propose(topics, [("/a/navigate_to_pose", ["nav2_msgs/action/NavigateToPose"])])
    assert found["map"] == {"topic": "/a/map"} and found["cmd_vel"]["type"] == "Twist"
    assert found["nav"]["action"] == "/a/navigate_to_pose" and images == ["/a/image"]


def test_check(tmp_path, capsys):
    out = tmp_path / "c.yaml"
    out.write_text("driver: {type: sim}\nvideo: {enabled: true, cameras: [{id: a, source: test}, "
                   "{id: a, source: ros_image}]}\n", encoding="utf-8")
    assert wizard.check(out, [], offline=True) == 1
    text = capsys.readouterr().out
    assert "repeated" in text and "needs a topic" in text and "fix:" in text
    out.write_text("drvier: {}\n", encoding="utf-8")
    assert wizard.check(out, [], offline=True) == 1
    assert "did you mean driver" in capsys.readouterr().out


@pytest.mark.parametrize("kind", ["driver", "module", "camera", "panel"])
def test_plugin_new_works(tmp_path, kind):
    name = f"demo_{kind}"
    assert wizard.plugin_new(kind, name, tmp_path) == 0
    assert wizard.plugin_new(kind, name, tmp_path) == 1
    if kind != "panel":
        problems = wizard.load_parts(tmp_path / "plugins" / "agent")
        assert not [p for p in problems if "plugin" in p]
        assert name in wizard.REGISTRY[kind]
        del wizard.REGISTRY[kind][name]


def test_battery_example():
    wizard.load_parts(os.path.join(os.path.dirname(__file__), "..", "plugins", "agent"))
    events, handlers = [], {}
    ctx = NS(on=handlers.__setitem__, event=lambda level, text: events.append(text))
    mod = wizard.REGISTRY["module"]["battery_alarm"]({"warn": 0.2}, ctx)
    mod.start()
    for level in (None, 0.5, 0.1, 0.1, 0.5, 0.1):
        handlers["battery"](level)
    assert len(events) == 2
