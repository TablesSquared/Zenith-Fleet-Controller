import os
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
pytestmark = pytest.mark.slow

PROBE = """
import zfleet, sys
from pathlib import Path
from zfleet.config import image_data, validate
from zfleet.station import Station
assert Path(zfleet.__file__).parents[1] == Path(sys.argv[1]).resolve(), zfleet.__file__
for name in ("generic", "tita", "biped", "microduck", "robomaster", "basic"):
    for top in (False, True):
        assert image_data(name, top)[3] is None, image_data(name, top)[3]
validate({"driver": {"type": "sim"}, "video": {"enabled": True, "cameras": [{"id": "a", "source": "test"}]}})
print(Station().missing_ui())
"""


def test_built_wheel_installs_with_images_and_explains_the_missing_ui(tmp_path):
    pytest.importorskip("pip")
    source = tmp_path / "source"
    source.mkdir()
    shutil.copy2(str(ROOT / "pyproject.toml"), str(source))
    shutil.copytree(str(ROOT / "zfleet"), str(source / "zfleet"), ignore=shutil.ignore_patterns("__pycache__"))

    def run(*args, **kwargs):
        done = subprocess.run([sys.executable, *args], capture_output=True, text=True, timeout=120, **kwargs)
        assert done.returncode == 0, done.stdout + done.stderr
        return done.stdout

    pip = ("-m", "pip", "--disable-pip-version-check", "--no-input")
    run(*pip, "wheel", "--no-deps", "--no-build-isolation", "--no-index", "-w", str(tmp_path / "dist"), str(source))
    wheel = next((tmp_path / "dist").glob("*.whl"))
    names = zipfile.ZipFile(wheel).namelist()
    assert sum(n.startswith("zfleet/images/") for n in names) == len(list((ROOT / "zfleet" / "images").iterdir()))
    site = tmp_path / "site"
    run(*pip, "install", "--no-deps", "--no-index", "--target", str(site), str(wheel))
    environment = {k: v for k, v in os.environ.items() if k != "ZFLEET_UI"}
    out = run("-c", PROBE, str(site), cwd=str(tmp_path), env=dict(environment, PYTHONPATH=str(site)))
    assert "UI files not found" in out and "--ui-dir" in out
