import os
import base64

import pytest

from zfleet.config import ConfigError, load, validate


def test_extends_environment_set_and_geo(tmp_path, monkeypatch):
    base = tmp_path / "base.yaml"
    child = tmp_path / "child.yaml"
    base.write_text("robot: {id: base, name: '${ROBOT_NAME:-Base}'}\nlimits: {vx: 0.2}\n", encoding="utf-8")
    child.write_text("extends: base.yaml\nrobot: {geo: {lat: 0, lng: 0, heading: 0}}\n", encoding="utf-8")
    monkeypatch.setenv("ROBOT_NAME", "Test Bot")
    cfg = load(child, ["robot.id=duck_2", "limits.vy=0"])
    assert cfg["robot"]["name"] == "Test Bot"
    assert cfg["robot"]["id"] == "duck_2"
    assert cfg["robot"]["geo"] == {"lat": 0, "lng": 0, "heading": 0}
    assert cfg["limits"]["vy"] == 0


@pytest.mark.parametrize("geo", [{"lat": 91, "lng": 0, "heading": 0}, {"lat": 0, "lng": 181, "heading": 0}, {"lat": 0, "lng": 0}, {"lat": float("nan"), "lng": 0, "heading": 0}])
def test_geo_validation_rejects_out_of_range_incomplete_and_nonfinite(geo):
    with pytest.raises(ConfigError, match="robot.geo"):
        validate({"robot": {"geo": geo}})


def test_unknown_key_names_closest_and_zero_limit_valid():
    with pytest.raises(ConfigError, match=r"did you mean footprint_radius"):
        validate({"robot": {"footprint_raduis": 0.2}})
    assert validate({"limits": {"vy": 0}})["limits"]["vy"] == 0


def test_driver_plugin_defaults_and_required_are_checked():
    with pytest.raises(ConfigError, match="driver"):
        validate({"driver": {"type": "sim", "starts": [0, 0, 0]}})


def test_image_paths_follow_extends_and_validate_content_signature(tmp_path):
    from zfleet.config import image_data
    png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/cWQAAAAASUVORK5CYII=")
    image = tmp_path / "tiny.png"
    image.write_bytes(png)
    base = tmp_path / "base.yaml"
    child = tmp_path / "child.yaml"
    base.write_text("robot: {image: tiny.png}\n", encoding="utf-8")
    child.write_text("extends: base.yaml\nrobot: {image_top: tiny.png}\n", encoding="utf-8")
    cfg = load(child)
    assert cfg["robot"]["image"] == str(image.resolve())
    data, mime, digest, error = image_data(cfg["robot"]["image"])
    assert data == png and mime == "image/png" and len(digest) == 12 and error is None
    corrupt = tmp_path / "fake.png"
    corrupt.write_bytes(b"not a png")
    assert image_data(str(corrupt))[3].startswith("image extension or content signature")


def test_builtin_ros_video_loaders_are_lazy_and_dropins_load_once(tmp_path):
    from uuid import uuid4
    from zfleet.api import REGISTRY
    from zfleet.plugins import load_plugins
    name = "test_" + uuid4().hex[:8]
    plugin_dir = tmp_path / "plugins" / "agent"
    plugin_dir.mkdir(parents=True)
    (plugin_dir / "once.py").write_text(
        "from zfleet.api import Driver, driver\n"
        "@driver(%r)\nclass Once(Driver):\n    pass\n" % name, encoding="utf-8")
    first = load_plugins(tmp_path)
    second = load_plugins(tmp_path)
    assert first is second
    assert name in REGISTRY["driver"]
    assert "ros2" in REGISTRY["driver"] and "video" in REGISTRY["module"]


@pytest.mark.parametrize("cfg", [
    {"safety": {"deadman_s": float("nan")}}, {"safety": {"lease_s": float("nan")}},
    {"safety": {"deadman_s": float("inf")}}, {"safety": {"deadman_s": True}},
    {"robot": {"footprint_radius": float("nan")}}, {"limits": {"vx": float("nan")}},
])
def test_values_that_would_disable_a_safety_timer_are_refused(cfg):
    with pytest.raises(ConfigError):
        validate(cfg)


def test_raw_zenoh_settings_reach_the_session_config(monkeypatch):
    from zfleet.agent import Agent
    config = Agent({"zenoh": {"transport/link/tx/lease": 1234}})._zenoh_config()
    assert config.get_json("transport/link/tx/lease") == "1234"
    with pytest.raises(Exception):
        Agent({"zenoh": {"no/such/key": 1}}).run()
