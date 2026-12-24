# [cheesecake] mixing, stop behaviour and all three outputs with fakes; no Pi needed
import argparse
import atexit
import sys
import time
from pathlib import Path
from types import ModuleType, SimpleNamespace as NS

import pytest

from zfleet import config, wizard
from zfleet.api import REGISTRY
from zfleet.plugins import load_plugins

ROOT = Path(__file__).resolve().parents[1]
wizard.load_parts(ROOT / "plugins" / "agent")
load_plugins(ROOT)
Basic = REGISTRY["driver"]["basic"]
mix = Basic.drive.__globals__["mix"]

PINS = {"left": {"forward": 5, "backward": 6, "enable": 12}, "right": {"forward": 16, "backward": 20}}


def make(motors=None, **cfg):
    events = []
    drv = Basic({"motors": motors, "wheel_separation": 0.2, "max_wheel_speed": 0.5, **cfg},
                NS(event=lambda level, text: events.append(text)))
    return drv, events


def test_mixing_and_saturation_keeps_turn_shape():
    assert mix(0.25, 0, 0.2, 0.5) == (0.5, 0.5)
    assert mix(0, 1.0, 0.2, 0.5) == pytest.approx((-0.2, 0.2))  # [cheesecake] left turn
    left, right = mix(0.5, 2.0, 0.2, 0.5)  # [cheesecake] 0.3 and 0.7 m/s wanted
    assert right == 1.0 and left / right == pytest.approx(3 / 7)
    assert mix(-2, 0, 0.2, 0.5) == (-1.0, -1.0)


def test_print_output_stops_on_stop_and_at_exit(capsys, monkeypatch):
    registered = []
    monkeypatch.setattr(atexit, "register", registered.append)
    drv, _ = make()
    drv.start()
    drv.drive(0.25, 9, 0)
    assert registered == [drv.stop] and "left=+0.50 right=+0.50" in capsys.readouterr().out
    registered[0]()
    assert "left=+0.00 right=+0.00" in capsys.readouterr().out
    drv.drive(0.25, 0, 0)  # [cheesecake] nothing moves after stop
    assert capsys.readouterr().out == ""


def test_exception_stops_motors():
    drv, _ = make()
    calls = []

    def broken(left, right):
        calls.append((left, right))
        if left:
            raise OSError("boom")

    drv.set_motors = broken
    drv.start()
    with pytest.raises(OSError):
        drv.drive(0.2, 0, 0)
    assert calls[-1] == (0.0, 0.0)
    drv.stop()


class Device:
    made = []

    def __init__(self, pin=None, **kw):
        self.pin, self.kw, self.value, self.closed, self.toggles = pin, kw, 0, False, 0
        Device.made.append(self)

    def toggle(self):
        self.toggles += 1

    def close(self):
        self.closed = True


def test_gpio_pins_invert_heartbeat(monkeypatch):
    Device.made = []
    module = ModuleType("gpiozero")
    module.Motor = module.DigitalOutputDevice = Device
    monkeypatch.setitem(sys.modules, "gpiozero", module)
    motors = {"type": "gpio", "heartbeat": 26, **PINS, "right": {**PINS["right"], "invert": True}}
    drv, _ = make(motors)
    drv.start()
    left, right, beat = Device.made
    assert left.kw == {"forward": 5, "backward": 6, "enable": 12} and right.kw["enable"] is None
    drv.drive(0.25, 0, 0)
    assert (left.value, right.value) == (0.5, -0.5)
    time.sleep(0.35)
    assert beat.pin == 26 and beat.toggles >= 2
    drv.halt()
    assert (left.value, right.value) == (0, 0)
    drv.drive(0.25, 0, 0)
    drv.stop()
    assert (left.value, right.value) == (0, 0) and all(d.closed for d in Device.made)


def test_serial_repeats_and_never_resumes_after_unplug(monkeypatch):
    ports = []

    class Port:
        def __init__(self, port, baud, **kw):
            self.name, self.lines, self.broken, self.closed = (port, baud), [], False, False
            ports.append(self)

        def write(self, data):
            if self.broken:
                raise OSError("unplugged")
            self.lines.append(data)

        def close(self):
            self.closed = True

    module = ModuleType("serial")
    module.Serial = Port
    monkeypatch.setitem(sys.modules, "serial", module)
    drv, events = make({"type": "serial", "port": "/dev/x"})
    drv.start()
    drv.drive(0.25, 0, 0)
    time.sleep(0.35)
    assert ports[0].name == ("/dev/x", 115200) and ports[0].lines.count(b"M 128 128\n") >= 3
    ports[0].broken = True
    end = time.monotonic() + 5
    while len(ports) < 2 or not ports[1].lines:
        assert time.monotonic() < end
        time.sleep(0.05)
    assert ports[0].closed and set(ports[1].lines) == {b"M 0 0\n"} and len(events) == 1
    drv.stop()
    assert ports[1].lines[-1] == b"M 0 0\n" and ports[1].closed


def test_missing_library_has_a_hint(monkeypatch):
    for module, kind in (("gpiozero", "gpio"), ("serial", "serial")):
        monkeypatch.setitem(sys.modules, module, None)
        with pytest.raises(RuntimeError, match="sudo apt install"):
            make({"type": kind})[0].start()


def test_config_and_wizard():
    cfg = config.load(ROOT / "configs" / "raspberry-pi.yaml")
    assert cfg["driver"]["type"] == "basic" and cfg["driver"]["motors"]["type"] == "print"
    assert cfg["limits"]["vy"] == 0 and cfg["video"]["cameras"][0]["codec"] == "jpeg"
    assert not cfg["slam"]["enabled"] and not cfg["nav"]["enabled"] and cfg["robot"]["geo"] is None
    args = wizard.add_arguments(argparse.ArgumentParser()).parse_args(
        ["--yes", "--driver", "basic", "--motors", "gpio"])
    built = wizard.build(args)
    assert built["limits"]["vy"] == 0 and not built["slam"]["enabled"]
    assert built["driver"]["motors"]["left"]["forward"] == 5
    assert built["video"]["cameras"][0]["codec"] == "jpeg"
    config.validate(built)


def test_new_accepts_the_cli_namespace(tmp_path):
    out = tmp_path / "pi.yaml"
    assert wizard.new(NS(args=["--yes", "--driver", "basic", "--out", str(out)])) == 0
    assert config.load(out)["driver"]["type"] == "basic"
