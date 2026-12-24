import uuid

import pytest

from zfleet import plugins
from zfleet.api import REGISTRY
from zfleet.config import ConfigError, validate


def write(folder, name, text):
    path = folder / "plugins" / "agent" / (name + ".py")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def test_loading_twice_runs_and_registers_once(tmp_path):
    name = "once_" + uuid.uuid4().hex[:8]
    write(tmp_path, name, "from zfleet.api import Driver, driver\n"
          "open(__file__ + '.runs', 'a').write('x')\n@driver(%r)\nclass Once(Driver): pass\n" % name)
    plugins.load_plugins(tmp_path)
    plugins.load_plugins(tmp_path)
    assert plugins.load_folder(tmp_path / "plugins" / "agent") == []
    assert (tmp_path / "plugins" / "agent" / (name + ".py.runs")).read_text() == "x"
    assert name in REGISTRY["driver"]


def test_broken_plugin_registers_nothing_and_matters_only_when_named(tmp_path):
    name = "half_" + uuid.uuid4().hex[:8]
    write(tmp_path, name, "from zfleet.api import Driver, driver\n"
          "@driver(%r)\nclass Half(Driver): pass\nraise RuntimeError('boom')\n" % name)
    plugins.load_plugins(tmp_path)
    assert name not in REGISTRY["driver"]
    assert any("boom" in p for p in plugins.load_folder(tmp_path / "plugins" / "agent"))
    assert validate({"driver": {"type": "sim"}})
    with pytest.raises(ConfigError, match="driver.type"):
        validate({"driver": {"type": name}})
