from pathlib import Path

import pytest

from zfleet import config, wizard
from zfleet.api import REGISTRY
from zfleet.drivers import ros2

wizard.load_parts()
CONFIGS = Path(__file__).resolve().parents[1] / "configs"
NAMES = ["template", "tita", "slam-biped", "microduck", "robomaster-ep", "raspberry-pi"]
IMAGES = {"template": "generic", "tita": "tita", "slam-biped": "biped", "microduck": "microduck",
          "robomaster-ep": "robomaster", "raspberry-pi": "basic"}


def load(name, *sets):
    return config.load(CONFIGS / f"{name}.yaml", sets)


@pytest.mark.parametrize("name", NAMES)
def test_loads_and_has_no_problems(name):
    cfg = load(name)
    assert cfg["robot"]["geo"] is None
    assert [p for p, _ in wizard.static_problems(cfg) if "importable" not in p and "missing," not in p
            and "is missing" not in p] == []


def test_template_names_every_key():
    text = (CONFIGS / "template.yaml").read_text(encoding="utf-8")
    keys = set(config.DEFAULTS) | set(config.DEFAULTS["robot"]) | set(config.DEFAULTS["safety"])
    keys |= set(ros2.Ros2Driver.DEFAULTS) | {k for part in ros2.SECTIONS.values() for k in part}
    keys |= {k for cls in ("webcam", "ros_image", "test") for k in REGISTRY["camera"][cls].DEFAULTS}
    assert [k for k in sorted(keys | {"geo"}) if f"{k}:" not in text] == []


def test_robot_specifics(monkeypatch):
    monkeypatch.delenv("TITA_NS", raising=False)
    tita = load("tita")
    assert tita["driver"]["namespace"] == "/tita" and not tita["slam"]["enabled"]
    assert tita["video"]["enabled"] and tita["video"]["cameras"][0]["codec"] == "h264"
    biped = load("slam-biped")
    assert (biped["limits"]["vx"], biped["limits"]["wz"]) == (0.15, 0.5) and not biped["video"]["enabled"]
    assert biped["driver"]["cmd_vel"]["topic"] == "/cmd_vel"
    duck = load("microduck", "robot.id=duck2")
    assert ros2.node_names(duck["driver"], duck["robot"]["id"])[0] == "/duck2"
    assert duck["slam"]["map_frame"] == "lab"
    assert duck["limits"] == {"vx": 0.15, "vy": 0.10, "wz": 0.8}


@pytest.mark.parametrize("name", NAMES)
def test_check_finds_nothing_but_missing_ros_and_the_image_exists(name, capsys):
    cfg = load(name)
    assert cfg["robot"]["image"] == IMAGES[name]
    for top in (False, True):
        assert config.image_data(cfg["robot"]["image"], top)[3] is None
    wizard.check(CONFIGS / f"{name}.yaml", [], offline=True)
    problems = [line for line in capsys.readouterr().out.splitlines() if line.startswith("problem:")]
    assert [p for p in problems if "rclpy" not in p] == []
